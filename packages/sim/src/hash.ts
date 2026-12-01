// FNV-1a over 32-bit integers, used for the match state hash.
export class Hasher {
  private h = 0x811c9dc5;

  add(n: number): void {
    let v = n | 0;
    for (let i = 0; i < 4; i++) {
      this.h ^= v & 0xff;
      this.h = Math.imul(this.h, 0x01000193);
      v >>>= 8;
    }
  }

  hex(): string {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }
}
