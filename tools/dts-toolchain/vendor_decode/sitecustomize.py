"""Decode driver-specific properties in the pinned dt-validate process."""

import os
import re
import struct
import sys
from contextlib import redirect_stderr
from io import StringIO

import dtschema
from dtschema import dtb
from libfdt import QUIET_NOTFOUND


LDO = re.compile(r"(?P<prefix>(?:slot[123]_)?(?P<chip>wl28681?c))_ldo[1-7]@(?:0[xX])?[0-9a-fA-F]+")
U32_TABLE_DRIVERS = {b"bk,bk96285", b"mt,mt5788"}


def compatibles(fdt, offset):
    raw = fdt.getprop(offset, "compatible", QUIET_NOTFOUND)
    return bytes(raw).split(b"\0")[:-1] if not isinstance(raw, int) else ()


def wire_format(fdt, nodename, offset):
    if U32_TABLE_DRIVERS.intersection(compatibles(fdt, offset)):
        return "temp_para", struct.Struct(">I")
    ldo = LDO.fullmatch(nodename)
    if ldo:
        parent = compatibles(fdt, fdt.parent_offset(offset))
        if any(("qcom," + ldo[key]).encode() in parent for key in ("prefix", "chip")):
            return "reg", struct.Struct(">H")
    return None, None


def standard_value(validator, fdt, nodename, offset, prop):
    if prop.name != "reg" or len(prop) % 4 == 0:
        return dtb.prop_value(validator, nodename, prop)
    # dt-schema can return a fallback value and print an error without raising.
    # Keep that result and attach the actual node to any messages it emitted.
    with redirect_stderr(StringIO()) as diagnostics:
        value = dtb.prop_value(validator, nodename, prop)
    for line in diagnostics.getvalue().splitlines():
        print(f"{fdt.get_path(offset)}:{line}", file=sys.stderr)
    return value


def driver_node_props(validator, fdt, nodename, offset):
    field, unit = wire_format(fdt, nodename, offset)

    # dt-schema 2026.6 chooses a wire type by property name, before matching a
    # node's compatible. Only the driver's field needs contextual decoding.
    values = {}
    prop_offset = fdt.first_property_offset(offset, QUIET_NOTFOUND)
    while prop_offset >= 0:
        prop = fdt.get_property_by_offset(prop_offset)
        if prop.name != field:
            try:
                values[prop.name] = standard_value(validator, fdt, nodename, offset, prop)
            except UnicodeDecodeError as error:
                # stderr blocks release. Continue decoding the remaining fields
                # and nodes so one invalid string cannot hide other diagnostics.
                print(f"Could not decode {fdt.get_path(offset)}:{prop.name}: {error}", file=sys.stderr)
        elif not prop or len(prop) % unit.size or (field == "reg" and len(prop) != unit.size):
            expected = "one u16 (2 bytes)" if field == "reg" else "a nonempty u32 array (4-byte cells)"
            print(f"{fdt.get_path(offset)}:{field}: expected {expected}, got {len(prop)} bytes", file=sys.stderr)
        else:
            cells = [dtschema.sized_int(value, size=8 * unit.size) for value, in unit.iter_unpack(prop)]
            # Upstream address fixups expect a row even for a single register.
            values[field] = [cells] if field == "reg" else cells
        prop_offset = fdt.next_property_offset(prop_offset, QUIET_NOTFOUND)
    return values


def first_node(validator, fdt, nodename, offset):
    # A launcher that disables Python site modules must not silently bypass the
    # driver width checks. Acknowledge only when the decoder is actually used.
    with open(os.environ["WISEEFF_DTS_DECODER_RECEIPT"], "x"):
        pass
    dtb.node_props = driver_node_props
    return driver_node_props(validator, fdt, nodename, offset)


if "WISEEFF_DTS_DECODER_RECEIPT" in os.environ:
    if dtschema.__version__ != os.environ["WISEEFF_DTS_SCHEMA_VERSION"]:
        raise RuntimeError(f"Unexpected dt-schema version {dtschema.__version__}")
    dtb.node_props = first_node
