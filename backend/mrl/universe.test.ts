import { expect, test } from "bun:test";
import { parseUniverse, universeEqual, universeLeq, universeText } from "./universe";

test("universe parser normalizes numeric successors and max", () => {
  expect(universeText(parseUniverse("max(0, 1, max(0, 1))"))).toBe("max(0,0+1)");
  expect(universeEqual(parseUniverse("max(0, 1)"), parseUniverse("max(1, 0)"))).toBe(true);
});

test("universe ordering is cumulative for successor levels", () => {
  expect(universeLeq(parseUniverse("0"), parseUniverse("2"))).toBe(true);
  expect(universeLeq(parseUniverse("1"), parseUniverse("max(0, 2)"))).toBe(true);
  expect(universeLeq(parseUniverse("2"), parseUniverse("1"))).toBe(false);
});

test("universe context resolves parameters", () => {
  const level = parseUniverse("u+1");
  expect(universeText(level)).toBe("u+1");
  expect(universeLeq(level, parseUniverse("2"), new Map([["u", parseUniverse("1")]]))).toBe(true);
});
