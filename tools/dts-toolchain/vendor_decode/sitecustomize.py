"""Decode driver-specific properties in the pinned dt-validate process."""

import os
import re
import struct
import sys

import dtschema
from dtschema import dtb
from libfdt import QUIET_NOTFOUND


LDO = re.compile(r"(?P<prefix>(?:slot[123]_)?(?P<chip>wl28681?c))_ldo[1-7]@(?:0[xX])?[0-9a-fA-F]+")
upstream_node_props = dtb.node_props


def compatibles(fdt, offset):
    raw = fdt.getprop(offset, "compatible", QUIET_NOTFOUND)
    return bytes(raw).split(b"\0")[:-1] if not isinstance(raw, int) else ()


def driver_node_props(validator, fdt, nodename, offset):
    if b"bk,bk96285" in compatibles(fdt, offset):
        field, unit = "temp_para", struct.Struct(">I")
    else:
        ldo = LDO.fullmatch(nodename)
        if not ldo:
            return upstream_node_props(validator, fdt, nodename, offset)
        parent = compatibles(fdt, fdt.parent_offset(offset))
        if not any(("qcom," + ldo[key]).encode() in parent for key in ("prefix", "chip")):
            return upstream_node_props(validator, fdt, nodename, offset)
        field, unit = "reg", struct.Struct(">H")

    # dt-schema 2026.6 chooses a wire type by property name, before matching a
    # node's compatible. Only the driver's field needs contextual decoding.
    values = {}
    prop_offset = fdt.first_property_offset(offset, QUIET_NOTFOUND)
    while prop_offset >= 0:
        prop = fdt.get_property_by_offset(prop_offset)
        if prop.name != field:
            try:
                values[prop.name] = dtb.prop_value(validator, nodename, prop)
            except Exception as error:
                print(f"Could not decode {fdt.get_path(offset)}:{prop.name}: {error}", file=sys.stderr)
                raise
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
