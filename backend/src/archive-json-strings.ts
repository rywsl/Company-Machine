const quote = 0x22;
const backslash = 0x5c;
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

function joinBytes(parts: Uint8Array[], length: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function invalidString(): Error {
  return new Error("invalid JSON string in archive");
}

// Field names may include secrets. Only carry the marker IDs needed to reopen
// the corresponding local cards, never a key or the resulting value.
export class ArchiveCredentialKeyConflict extends Error {
  readonly sourceIds = new Set<string>();
  constructor(readonly scope: "document" | "attachment", originals: string[]) {
    super("conflicting linked archive keys");
    for (const key of originals) {
      for (const match of key.matchAll(/__MAO_(?:value|ref)_([a-f0-9-]{36})__/g)) this.sourceIds.add(match[1]);
    }
  }
}

export class ArchiveObjectKeys {
  private readonly sources = new Map<string, string>();
  constructor(private readonly scope: "document" | "attachment") {}

  record(original: string, replacement: string) {
    const prior = this.sources.get(replacement);
    if (prior !== undefined && prior !== original) throw new ArchiveCredentialKeyConflict(this.scope, [prior, original]);
    this.sources.set(replacement, original);
  }
}

/** Changes decoded JSON strings, including keys, without parsing or reformatting surrounding records. */
export class ArchiveJsonStrings {
  private tokenParts: Uint8Array[] = [];
  private tokenLength = 0;
  private escaped = false;
  private didChange = false;
  private readonly containers: Array<ArchiveObjectKeys | null> = [];
  private expectKey = false;

  constructor(private readonly replace: (text: string) => string) {}

  get changed(): boolean { return this.didChange; }

  // Track only structure outside string tokens. Closing an object releases
  // its keys immediately, including between records in a JSONL stream.
  private structure(bytes: Uint8Array) {
    for (const byte of bytes) {
      switch (byte) {
        case 0x7b: // {
          this.containers.push(new ArchiveObjectKeys("attachment"));
          this.expectKey = true;
          break;
        case 0x5b: // [
          this.containers.push(null);
          this.expectKey = false;
          break;
        case 0x7d: // }
        case 0x5d: // ]
          this.containers.pop();
          this.expectKey = false;
          break;
        case 0x2c: // ,
          this.expectKey = !!this.containers.at(-1);
          break;
        case 0x3a: // :
          this.expectKey = false;
      }
    }
  }

  push(bytes: Uint8Array, final = false): Uint8Array {
    const parts: Uint8Array[] = [];
    let length = 0;
    const append = (part: Uint8Array) => {
      if (!part.length) return;
      parts.push(part);
      length += part.length;
    };

    let offset = 0;
    while (offset < bytes.length) {
      let start = offset;
      if (!this.tokenLength) {
        start = bytes.indexOf(quote, offset);
        const outside = bytes.subarray(offset, start < 0 ? bytes.length : start);
        this.structure(outside);
        append(outside);
        if (start < 0) break;
        offset = start + 1;
      }

      let closed = false;
      while (offset < bytes.length) {
        const byte = bytes[offset++];
        if (byte < 0x20) throw invalidString();
        if (this.escaped) this.escaped = false;
        else if (byte === backslash) this.escaped = true;
        else if (byte === quote) {
          closed = true;
          break;
        }
      }

      const segment = bytes.subarray(start, offset);
      if (!closed) {
        // A caller may reuse its buffer for the next push.
        this.tokenParts.push(new Uint8Array(segment));
        this.tokenLength += segment.length;
        break;
      }
      let token = segment;
      if (this.tokenLength) {
        this.tokenParts.push(segment);
        token = joinBytes(this.tokenParts, this.tokenLength + segment.length);
        this.tokenParts = [];
        this.tokenLength = 0;
      }
      let original: string;
      try {
        original = JSON.parse(decoder.decode(token)) as string;
      } catch {
        throw invalidString();
      }
      const replacement = this.replace(original);
      if (this.expectKey) this.containers.at(-1)?.record(original, replacement);
      this.expectKey = false;
      if (replacement === original) append(token);
      else {
        append(encoder.encode(JSON.stringify(replacement)));
        this.didChange = true;
      }
    }
    if (final && this.tokenLength) throw invalidString();
    return joinBytes(parts, length);
  }
}
