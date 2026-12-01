// Renders a share-card tree (src/share-card.js) to PNG inside the Worker:
// satori lays it out as SVG, resvg rasterizes it. Workers can't compile wasm
// from bytes at runtime, so both wasm files are imported as modules (wrangler
// compiles them at upload) and the fonts come in as Data modules
// (`rules` in wrangler.jsonc). Only src/index.js imports this file; tests use
// share-card.js directly.
// satori is pinned to 0.32.0: 0.33+ shapes text with harfbuzzjs, which loads its
// wasm from import.meta.url and fails in Workers ("reading 'href'").
import satori, { init as initSatori } from "satori/standalone";
import yogaWasm from "satori/yoga.wasm";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import playfair700 from "./og-fonts/playfair-display-latin-700-normal.woff";
import playfair800 from "./og-fonts/playfair-display-latin-800-normal.woff";
import dmSans500 from "./og-fonts/dm-sans-latin-500-normal.woff";
import dmSans700 from "./og-fonts/dm-sans-latin-700-normal.woff";
import { CARD_W, CARD_H } from "./share-card.js";

const FONTS = [
  { name: "Playfair Display", data: playfair700, weight: 700, style: "normal" },
  { name: "Playfair Display", data: playfair800, weight: 800, style: "normal" },
  { name: "DM Sans", data: dmSans500, weight: 500, style: "normal" },
  { name: "DM Sans", data: dmSans700, weight: 700, style: "normal" }
];

let ready = null;
function ensureWasm() {
  if (!ready) {
    ready = Promise.all([initSatori(yogaWasm), initWasm(resvgWasm)]).catch((err) => {
      ready = null; // let the next request try again
      throw err;
    });
  }
  return ready;
}

export async function renderCardPng(tree) {
  await ensureWasm();
  const svg = await satori(tree, { width: CARD_W, height: CARD_H, fonts: FONTS });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: CARD_W } });
  try {
    return resvg.render().asPng();
  } finally {
    resvg.free?.();
  }
}
