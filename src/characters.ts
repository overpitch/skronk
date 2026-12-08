/**
 * Who you look like. Only looks: every character has the same hit box and moves
 * the same, and the sim never knows which one anyone is. Shared by the browser
 * (menu, models) and the server (which passes each player's choice on to everyone).
 */
export interface Character {
  id: string;
  /** What players see in the menu. */
  label: string;
}

/** Players' choices, menu order. The first is the default. */
export const PLAYER_CHARACTERS: readonly Character[] = [
  { id: "spectre", label: "Spectre" },
  { id: "trooper", label: "Trooper" },
  { id: "hazmat", label: "Hazmat" },
  { id: "sweater", label: "Sweater" },
  { id: "jacket", label: "White jacket" },
  { id: "tshirt", label: "T-shirt" },
];

export const DEFAULT_CHARACTER = PLAYER_CHARACTERS[0].id;

/** Bots look like robots, so you can tell them from people at a glance. */
export const BOT_CHARACTERS = ["xbot", "ybot"] as const;

export const botCharacter = (index: number) => BOT_CHARACTERS[index % BOT_CHARACTERS.length];

export const isPlayerCharacter = (id: unknown): id is string => typeof id === "string" && PLAYER_CHARACTERS.some((c) => c.id === id);

const OTHER_LABELS: Record<string, string> = { xbot: "Bot X", ybot: "Bot Y", zombie: "Zombie (Horde)" };

export const characterLabel = (id: string) => PLAYER_CHARACTERS.find((c) => c.id === id)?.label ?? OTHER_LABELS[id] ?? id;
