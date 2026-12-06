import { readFileSync } from "node:fs";
import { adoptConstitution, initializeConstitutionAuthority, readConstitutionAuthority } from "../backend/src/constitution-authority";

try {
  const [command, directory, keyPath, cardPath, ...extra] = process.argv.slice(2);
  const usage = "Use: init DIR PUBLIC_KEY | status DIR [MIN_VERSION] | approve DIR PRIVATE_KEY CARD_JSON";
  if (!directory || extra.length) throw new Error(usage);
  if (command === "init" && keyPath && !cardPath) {
    console.log(JSON.stringify(initializeConstitutionAuthority(directory, readFileSync(keyPath, "utf8"))));
  } else if (command === "status" && !cardPath) {
    const state = readConstitutionAuthority(directory, keyPath === undefined ? 0 : Number(keyPath));
    console.log(JSON.stringify({ id: state.trust.id, version: state.entries.length, digest: state.digest }));
  } else if (command === "approve" && keyPath && cardPath) {
    const card = JSON.parse(readFileSync(cardPath, "utf8"));
    const candidate = card.payload;
    if (card.kind !== "constitution_proposal" || (card.status !== "open" && card.status !== "claimed") || typeof card.id !== "string"
      || typeof candidate?.source !== "string" || typeof candidate?.digest !== "string" || typeof candidate?.base_digest !== "string"
      || !Number.isSafeInteger(candidate?.base_version)) throw new Error("Expected an open or claimed constitution proposal card");
    console.log(JSON.stringify(adoptConstitution(directory, readFileSync(keyPath, "utf8"), card.id,
      candidate.base_version, candidate.base_digest, candidate.source, candidate.digest)));
  } else {
    throw new Error(usage);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
