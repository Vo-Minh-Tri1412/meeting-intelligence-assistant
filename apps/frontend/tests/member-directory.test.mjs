import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDirectoryEmailLabel,
  lookupDirectoryName,
  upsertDirectoryDisplayName,
} from "../src/lib/memberDirectory.js";

test("lookupDirectoryName and formatDirectoryEmailLabel safely handle object, string, and malformed entries", () => {
  const directory = {
    "vmtriz234@gmail.com": {
      name: "Trí",
      email: "vmtriz234@gmail.com",
      aliases: "",
      role: "Project Lead",
    },
    "legacy@gmail.com": "Legacy User",
    "same@gmail.com": { name: "same@gmail.com", email: "same@gmail.com" },
    "malformed@gmail.com": { name: 12345 },
  };

  assert.equal(lookupDirectoryName(directory, "VMTRIZ234@gmail.com"), "Trí");
  assert.equal(lookupDirectoryName(directory, "legacy@gmail.com"), "Legacy User");
  assert.equal(lookupDirectoryName(directory, "malformed@gmail.com"), "");
  assert.equal(lookupDirectoryName(null, "vmtriz234@gmail.com"), "");

  assert.equal(
    formatDirectoryEmailLabel(directory, "vmtriz234@gmail.com"),
    "Trí (vmtriz234@gmail.com)",
  );
  assert.equal(
    formatDirectoryEmailLabel(directory, "same@gmail.com"),
    "same@gmail.com",
  );
  assert.equal(
    formatDirectoryEmailLabel(directory, "unknown@gmail.com"),
    "unknown@gmail.com",
  );
  assert.equal(formatDirectoryEmailLabel(directory, ""), "Unknown user");
});

test("upsertDirectoryDisplayName preserves existing project metadata in memberDirectory", () => {
  const initial = {
    "vmtriz234@gmail.com": {
      name: "Trí",
      email: "vmtriz234@gmail.com",
      aliases: "Minh Trí",
      role: "Project Lead",
    },
  };
  const updated = upsertDirectoryDisplayName(initial, "VMTRIZ234@gmail.com", "Võ Minh Trí");
  assert.deepEqual(updated["vmtriz234@gmail.com"], {
    name: "Võ Minh Trí",
    email: "vmtriz234@gmail.com",
    aliases: "Minh Trí",
    role: "Project Lead",
  });
});
