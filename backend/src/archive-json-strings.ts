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

/** Changes decoded JSON strings, including keys, without parsing or reformatting surrounding records. */
export class ArchiveJsonStrings {
  private tokenParts: Uint8Array[] = [];
  private tokenLength = 0;
  private escaped = false;
  private didChange = false;

  constructor(private readonly replace: (text: string) => string) {}

  get changed(): boolean { return this.didChange; }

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
        if (start < 0) {
          append(bytes.subarray(offset));
          break;
        }
        append(bytes.subarray(offset, start));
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
