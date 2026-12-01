"""Запускается в CI после `cap add android`: разрешения в манифесте и иконка приложения."""
import pathlib, shutil
from PIL import Image

root = pathlib.Path("android")
manifest = root / "app/src/main/AndroidManifest.xml"
text = manifest.read_text(encoding="utf-8")

lines = []
for perm in ("ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "CAMERA"):
    if f"android.permission.{perm}" not in text:
        lines.append(f'    <uses-permission android:name="android.permission.{perm}" />')
for feat in ("android.hardware.location.gps", "android.hardware.camera"):
    if feat not in text:
        lines.append(f'    <uses-feature android:name="{feat}" android:required="false" />')
text = text.replace("</manifest>", "\n".join(lines) + "\n</manifest>")
manifest.write_text(text, encoding="utf-8")

# иконка: убираем адаптивную иконку шаблона и кладём свои PNG
res = root / "app/src/main/res"
for d in res.glob("mipmap-anydpi*"):
    shutil.rmtree(d)
src = Image.open("docs/icons/icon-512.png").convert("RGBA")
for density, size in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
    d = res / f"mipmap-{density}"
    d.mkdir(exist_ok=True)
    for old in d.glob("ic_launcher*"):
        old.unlink()
    img = src.resize((size, size), Image.LANCZOS)
    img.save(d / "ic_launcher.png")
    img.save(d / "ic_launcher_round.png")
print("Android project prepared")
