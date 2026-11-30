import { randomInt } from "node:crypto";

// No 0/1/i/l/o, so a code read aloud or typed from a screenshot can't be mistaken.
const CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const CODE_LENGTH = 8;
const MAX_NAME_PART = 40;

// Standard letters only: Twi letters in names are mapped to the nearest plain letter.
const LETTER_MAP: Record<string, string> = { "ɔ": "o", "Ɔ": "O", "ɛ": "e", "Ɛ": "E" };

/** "Alex Dwamena ( Goli)" -> "alex-dwamena-goli" */
export function nameSlug(name: string): string {
  const plain = [...name.normalize("NFC")].map((ch) => LETTER_MAP[ch] ?? ch).join("");
  const slug = plain
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME_PART)
    .replace(/-+$/g, "");
  return slug || "rider";
}

/**
 * A readable link ending: the rider's name plus a short random code. The name is for people;
 * the code (about 40 bits) is what makes the link impossible to guess.
 */
export function newRiderToken(riderName: string): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${nameSlug(riderName)}-${code}`;
}

/** Links made before the name style are long random strings with no readable name. */
export function isNamedToken(token: string): boolean {
  return new RegExp(`^[a-z0-9]+(?:-[a-z0-9]+)*-[${CODE_ALPHABET}]{${CODE_LENGTH}}$`).test(token);
}

/** Loose on purpose: it accepts both the old random links and the new name links. */
export const TOKEN_FORMAT = /^[A-Za-z0-9_-]{8,90}$/;
