import { COLORS, EMOJI, LANGUAGES } from "./shared/constants";

type CheckedMemberFields = {
  name?: string;
  color?: string;
  emoji?: string;
  language?: "en" | "vi";
};

type MemberFieldResult =
  | { ok: true; value: CheckedMemberFields }
  | { ok: false; code: string; field: string };

export function cleanName(raw: unknown): string {
  return String(raw).trim().replace(/\s+/gu, " ").normalize("NFC");
}

export function checkMemberFields(
  body: unknown,
  { partial }: { partial: boolean },
): MemberFieldResult {
  const source = body !== null && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
  const has = (field: string) => Object.prototype.hasOwnProperty.call(source, field);
  const value: CheckedMemberFields = {};

  if (!partial || has("name")) {
    const name = typeof source.name === "string" ? cleanName(source.name) : "";
    if (name.length === 0) return { ok: false, code: "NAME_EMPTY", field: "name" };
    if ([...name].length > 24) {
      return { ok: false, code: "NAME_TOO_LONG", field: "name" };
    }
    value.name = name;
  }

  if (!partial || has("color")) {
    if (typeof source.color !== "string"
      || !COLORS.includes(source.color as (typeof COLORS)[number])) {
      return { ok: false, code: "COLOR_INVALID", field: "color" };
    }
    value.color = source.color as string;
  }

  if (!partial || has("emoji")) {
    if (typeof source.emoji !== "string"
      || !EMOJI.includes(source.emoji as (typeof EMOJI)[number])) {
      return { ok: false, code: "EMOJI_INVALID", field: "emoji" };
    }
    value.emoji = source.emoji as string;
  }

  if (!partial || has("language")) {
    if (typeof source.language !== "string"
      || !LANGUAGES.includes(source.language as (typeof LANGUAGES)[number])) {
      return { ok: false, code: "LANGUAGE_INVALID", field: "language" };
    }
    value.language = source.language as "en" | "vi";
  }

  return { ok: true, value };
}
