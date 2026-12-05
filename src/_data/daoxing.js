// 道星登记：src/_daoxing/S-0001.json（由网站上的“登记道星”表单经后台写入仓库）
// 按编号排列（先登记的在前）
import { readdir, readFile } from "node:fs/promises";

export default async function () {
  const dir = new URL("../_daoxing/", import.meta.url);
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => /^S-\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const list = await Promise.all(files.map(async (f) => JSON.parse(await readFile(new URL(f, dir), "utf8"))));
  return list.sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}
