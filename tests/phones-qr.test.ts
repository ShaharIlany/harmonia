// The QR encoder (qr.ts) against codes known to be right. Every version from 1 to 40 was read back with two decoders
// (jsQR and OpenCV) and compared module by module with the npm package qrcode when it was written; these keep it there.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { qrMatrix, qrSvg } from "../qr";

const draw = (m: boolean[][]) => m.map((row) => row.map((d) => (d ? "#" : ".")).join(""));
const LINK = "harmonia://pair?c=ABCD2345&n=Alex%E2%80%99s%20MacBook&u=http%3A%2F%2FAlexs-MacBook.local%3A4750&u=http%3A%2F%2F192.168.1.20%3A4750";

test("a short text gives the known code, module by module", () => {
  expect(draw(qrMatrix("harmonia"))).toEqual([
    "#######..##...#######",
    "#.....#..#.##.#.....#",
    "#.###.#..#.#..#.###.#",
    "#.###.#...#...#.###.#",
    "#.###.#..####.#.###.#",
    "#.....#.#.#...#.....#",
    "#######.#.#.#.#######",
    ".........##..........",
    "#..#.##.#..###.#.....",
    ".#####.###.#.#.###.##",
    "#..#..####.#..##.##.#",
    ".##.##....#.###..#.##",
    "#####.#.#..#..#..#...",
    "........##...###.#..#",
    "#######....##.####.#.",
    "#.....#.#.#...###..#.",
    "#.###.#.....#####..#.",
    "#.###.#.#....########",
    "#.###.#..#.#.######.#",
    "#.....#..#.##........",
    "#######.#.#..#.#.#.#.",
  ]);
});

test("a pairing link's code, and one of a version with more than one kind of block, are the known ones", () => {
  const sum = (text: string) => {
    const m = qrMatrix(text);
    return [(m.length - 17) / 4, createHash("sha256").update(draw(m).join("\n")).digest("hex").slice(0, 16)];
  };
  expect(sum(LINK)).toEqual([8, "f1b92c7d8b655630"]);
  expect(sum("x".repeat(500))).toEqual([17, "34f2657890348f6b"]);
});

test("text longer than any code is an error", () => {
  expect(qrMatrix("x".repeat(2331))).toHaveLength(177);
  expect(() => qrMatrix("x".repeat(2332))).toThrow("too long");
});

test("the SVG is black on white with a margin, and holds nothing of the text", () => {
  const svg = qrSvg(LINK);
  const size = qrMatrix(LINK).length + 8;
  expect(svg).toContain(`viewBox="0 0 ${size} ${size}"`);
  expect(svg).toContain(`<path fill="#fff" d="M0 0h${size}v${size}H0z"/>`);
  expect(svg).toMatch(/<path fill="#000" d="(M\d+ \d+h\d+v1h-\d+z)+"\/><\/svg>$/);
  expect(qrSvg("<script>alert(1)</script>")).not.toContain("script");
  // Every dark module is in the path once.
  const dark = [...svg.matchAll(/M\d+ \d+h(\d+)v1/g)].reduce((n, m) => n + Number(m[1]), 0);
  expect(dark).toBe(qrMatrix(LINK).flat().filter(Boolean).length);
});
