// CSS 颜色的解析，成片（FFmpeg）和 CapCut / 剪映草稿共用一份：同一个写法在两边一定是同一个颜色

/** 各分量都在 0–1 */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** CSS 的全部颜色名 */
const NAMED = new Map(
  `aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000
blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e
coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b
darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00
darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f
darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff
firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520
gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0
khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080
lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a
lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0
lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3
mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc
mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080
oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98
paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6
purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460
seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090
snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 transparent 00000000
turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32`
    .match(/[a-z]+\s+[0-9a-f]+/g)!
    .map((pair) => pair.split(/\s+/) as [string, string])
);

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** CSS 颜色 → 0–1 的分量；认不出返回 null */
export function parseColor(input: string | undefined): Rgba | null {
  const raw = String(input ?? '').trim().toLowerCase();
  const named = NAMED.get(raw);
  const text = named ? `#${named}` : raw;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
  if (hex) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
    const at = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255;
    return { r: at(0), g: at(2), b: at(4), a: full.length === 8 ? at(6) : 1 };
  }
  const fn = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(text);
  if (!fn) return null;
  const parts = fn[2].trim().split(/\s*[,/]\s*|\s+/);
  if (parts.length < 3 || parts.length > 4) return null;
  const num = (part: string, full: number) => {
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg)?$/.exec(part);
    return m ? (m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]) / full) : NaN;
  };
  const a = parts[3] === undefined ? 1 : clamp01(num(parts[3], 1));
  let rgb: number[];
  if (fn[1] === 'rgb') {
    rgb = parts.slice(0, 3).map((p) => clamp01(num(p, 255)));
  } else {
    const h = (((num(parts[0], 360) % 1) + 1) % 1) * 12;
    const s = clamp01(num(parts[1], 100));
    const l = clamp01(num(parts[2], 100));
    rgb = [0, 8, 4].map((n) => {
      const k = (n + h) % 12;
      return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    });
  }
  return [...rgb, a].some(Number.isNaN) ? null : { r: rgb[0], g: rgb[1], b: rgb[2], a };
}

export const hexOf = (c: Rgba) => `#${[c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

/** 写成 FFmpeg 的颜色；认不出（渐变等）就用 fallback，交给 FFmpeg 会让整个导出失败 */
export function parseColorToFfmpeg(input: string | undefined, fallback = 'white'): string {
  const c = parseColor(input);
  return c ? `0x${hexOf(c).slice(1)}${c.a < 1 ? `@${c.a.toFixed(3)}` : ''}` : fallback;
}
