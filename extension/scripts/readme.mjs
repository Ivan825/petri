// Copies the repo README into the extension for the Marketplace page.
// The Marketplace rejects SVG images, so the logo becomes the PNG icon.
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
const readme = readFileSync("../README.md", "utf8")
  .replace(/<picture>[\s\S]*?<\/picture>/, '<img src="extension/media/icon.png" alt="Petri" height="72">')
  // Badge images served as SVG (Codespaces) become plain links.
  .replace(/\[!\[([^\]]+)\]\(https:\/\/github\.com\/codespaces\/badge\.svg\)\]\(([^)]+)\)/g, "[$1]($2)");
writeFileSync("README.md", readme);
copyFileSync("../CHANGELOG.md", "CHANGELOG.md");
