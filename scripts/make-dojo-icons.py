# 道场“添加到桌面”的备用图标：道场还没有上传标识时，用道场名第一个字生成 PNG（苹果手机和部分安卓手机只认 PNG）
# 在本机运行：python scripts/make-dojo-icons.py   （新建道场后运行一次即可；道场上传了标识就自动改用标识）
# 输出：src/assets/dojos/<代号>/app-icon.png（512×512）和 app-icon-180.png（苹果）
import glob, json, os
from PIL import Image, ImageDraw, ImageFont

GREEN, PAPER = "#3b7a4f", "#f8f5ee"
FONTS = ["C:/Windows/Fonts/NotoSerifSC-VF.ttf", "C:/Windows/Fonts/simsun.ttc", "C:/Windows/Fonts/msyh.ttc"]


def icon(ch, size):
    S = 4
    W = size * S
    img = Image.new("RGB", (W, W), PAPER)
    d = ImageDraw.Draw(img)
    r = W * 0.39
    d.ellipse([W / 2 - r, W / 2 - r, W / 2 + r, W / 2 + r], fill=GREEN)
    font = next(ImageFont.truetype(f, int(W * 0.42)) for f in FONTS if os.path.exists(f))
    try:
        font.set_variation_by_axes([600])
    except Exception:
        pass
    d.text((W / 2, W / 2), ch, font=font, fill="#ffffff", anchor="mm")
    return img.resize((size, size), Image.LANCZOS)


for f in glob.glob("src/zh/dojos/*.11tydata.json"):
    slug = os.path.basename(f).split(".")[0]
    title = json.load(open(f, encoding="utf-8")).get("title") or slug
    out = f"src/assets/dojos/{slug}/"
    os.makedirs(out, exist_ok=True)
    icon(title[0], 512).save(out + "app-icon.png")
    icon(title[0], 180).save(out + "app-icon-180.png")
    print(slug, title[0])
