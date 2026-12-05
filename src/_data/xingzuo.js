// 星座：src/_xingzuo/C-0001.json（由后台根据数据库生成，每次加入、离开、连线都会重写）
// 按编号排列（先登记的在前）
import { readdir, readFile } from "node:fs/promises";

export default async function () {
  const dir = new URL("../_xingzuo/", import.meta.url);
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => /^C-\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const list = await Promise.all(files.map(async (f) => JSON.parse(await readFile(new URL(f, dir), "utf8"))));
  return list.sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}
