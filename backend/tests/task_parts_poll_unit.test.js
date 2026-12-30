const fs = require("fs");
const path = require("path");
const ts = require(path.join(__dirname, "../../node_modules/typescript"));

const source = fs.readFileSync(path.join(__dirname, "../../src/utils/taskPartsPoll.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
const compiled = { exports: {} };
new Function("module", "exports", "require", outputText)(compiled, compiled.exports, require);
const { applyTaskPartsPoll, shouldKeepLocalPartsOnPoll } = compiled.exports;

describe("task parts poll", () => {
  test("keeps a later local parts list and does not patch the older server list", () => {
    const localParts = [{ name: "Fiktiv reservedel", quantity: 3 }];
    const polledParts = [{ name: "Fiktiv reservedel", quantity: 1 }];

    expect(shouldKeepLocalPartsOnPoll("entry-1", "entry-1")).toBe(true);

    const next = applyTaskPartsPoll({
      localEntryId: "entry-1",
      localParts,
      localRevision: 2,
      polledEntryId: "entry-1",
      polledParts,
      polledRevision: 1,
    });

    expect(next.parts).toBe(localParts);
    expect(next.parts[0].quantity).toBe(3);
    expect(next.revision).toBe(2);
    expect(next.patch).toBe(false);
  });

  test("loads server parts when the poll opens a different entry", () => {
    const polledParts = [{ name: "Fiktiv reservedel", quantity: 1 }];
    const next = applyTaskPartsPoll({
      localEntryId: null,
      localParts: [],
      localRevision: 0,
      polledEntryId: "entry-2",
      polledParts,
      polledRevision: 4,
    });

    expect(next.parts).toBe(polledParts);
    expect(next.revision).toBe(4);
    expect(next.patch).toBe(false);
  });

  test("keeps a local list the server rejected", () => {
    const rejectedLocalParts = [{ name: "Fiktiv reservedel", quantity: 3 }];
    const next = applyTaskPartsPoll({
      localEntryId: "entry-1",
      localParts: rejectedLocalParts,
      localRevision: 3,
      polledEntryId: "entry-1",
      polledParts: [{ name: "Fiktiv reservedel", quantity: 1 }],
      polledRevision: 2,
    });

    expect(next.parts[0].quantity).toBe(3);
    expect(next.revision).toBe(3);
    expect(next.patch).toBe(false);
  });
});
