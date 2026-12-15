import { describe, expect, it } from "vitest";

import { initialState } from "@/infrastructure/mock/prototypeState";
import { parameterRecordFromDto, parameterRecordToDto } from "@/test/retired-parameters/dto";

describe("http dto mappers", () => {
  it("round-trips a parameter record through the dto boundary", () => {
    const source = initialState.parameters[0];

    expect(parameterRecordFromDto(parameterRecordToDto(source))).toEqual(source);
  });
});
