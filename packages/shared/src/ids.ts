const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RANDOM_BYTE_LENGTH = 10;
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;

export type IdPrefix =
  | "prj"
  | "tsk"
  | "run"
  | "dpl"
  | "art"
  | "evt"
  | "aud"
  | "apr"
  | "tool"
  | "chs"
  | "chm"
  | "cht"
  | "pln"
  | "plm"
  | "ver"
  | "evd"
  | "chk"
  | "cmd"
  | "lck"
  | "mq"
  | "chp"
  | "pvar"
  | "adr";

function encodeTime(timestamp: number, length: number): string {
  let remaining = timestamp;
  let output = "";
  for (let index = 0; index < length; index += 1) {
    output = CROCKFORD_ALPHABET.charAt(remaining % 32) + output;
    remaining = Math.floor(remaining / 32);
  }
  return output;
}

function encodeRandom(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }
  let output = "";
  for (let index = 0; index < RANDOM_LENGTH; index += 1) {
    output = CROCKFORD_ALPHABET.charAt(Number(value & 31n)) + output;
    value >>= 5n;
  }
  return output;
}

export function newId(
  prefix: IdPrefix,
  now: number = Date.now(),
  random: Uint8Array = crypto.getRandomValues(new Uint8Array(RANDOM_BYTE_LENGTH)),
): string {
  if (random.length < RANDOM_BYTE_LENGTH) {
    throw new RangeError(`newId requires ${RANDOM_BYTE_LENGTH} random bytes`);
  }
  return `${prefix}_${encodeTime(now, TIME_LENGTH)}${encodeRandom(random.subarray(0, RANDOM_BYTE_LENGTH))}`;
}
