// The BUSY Bar's fonts, by how far each printable ASCII character moves the pen, for laying out text here so the
// bar app only draws it. Measured from the firmware's own fonts (the same glyphs the bar renders). Each table is a
// string over the characters from " " (32) to "~" (126); a character's advance is its code minus "0".

const ADVANCE = {
  small:
    "22464552334423234344444444234444555555555245465555554546444333444444443442342644443434464444245",
  normal:
    "53466872334634456666666666234646866666666456586666666668666353655555555554454655554555666554346",
  bold: "54489982444734467777777777235757:777766775676:877777778;777464755666666665565866665666787665456",
} as const;

export type BarFont = keyof typeof ADVANCE;

/** Width in pixels of a text in a font; characters outside printable ASCII count as nothing (the bar cannot draw them) */
export const textWidth = (text: string, font: BarFont): number => {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 && code <= 126) width += ADVANCE[font].charCodeAt(code - 32) - 48;
  }
  return width;
};

/** Only what the bar's fonts can draw: printable ASCII, single spaces */
export const ascii = (text: string): string =>
  text
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Lines of at most `width` pixels, broken between words; a word wider than the line gets a line of its own */
export const wrap = (text: string, width: number, font: BarFont = "small"): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of ascii(text).split(" ")) {
    if (!word) continue;
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, font) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
};

/** One line: words dropped from the end until it fits, and a trailing comma with them */
export const fit = (text: string, width: number, font: BarFont = "small"): string => {
  const words = ascii(text).split(" ");
  while (words.length > 1 && textWidth(words.join(" "), font) > width) words.pop();
  return words.join(" ").replace(/,$/, "");
};
