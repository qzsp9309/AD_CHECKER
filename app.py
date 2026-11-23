import os
import json
import math
import shutil
import hashlib
import zipfile
import tempfile
import subprocess
from io import BytesIO

import streamlit as st
import streamlit.components.v1 as components
from PIL import Image, ImageOps

st.set_page_config(page_title="소재 규격 검수기", layout="wide")

IMAGE_TYPES = ["jpg", "jpeg", "png", "webp"]
VIDEO_TYPES = ["mp4", "mov", "avi"]
PREVIEW_MAX = (720, 900)


RATIOS = {"3:4": (3, 4), "4:5": (4, 5), "9:16": (9, 16), "1:1": (1, 1), "16:9": (16, 9)}


def matches_ratio(w, h, fmt):
    a, b = RATIOS[fmt]
    # Allow one pixel of rounding on either axis.
    return w > 0 and h > 0 and abs(w * b - h * a) <= max(a, b)


def ratio_label(w, h):
    if not w or not h:
        return "-"
    candidates = [label for label in RATIOS if matches_ratio(w, h, label)]
    if candidates:
        return min(candidates, key=lambda label: abs(w - h * target_ratio(label)))
    return f"{w/h:.3f}:1"


def target_ratio(fmt):
    a, b = RATIOS[fmt]
    return a / b


def file_identity(upload):
    # Streamlit 업로드 객체에서 추가적인 전체 바이트 복사를 하지 않음
    return (upload.name, upload.size, hashlib.sha256(upload.getbuffer()).hexdigest())


def temp_upload(upload):
    suffix = os.path.splitext(upload.name)[1].lower()
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as out:
        upload.seek(0)
        shutil.copyfileobj(upload, out, length=1024*1024)
        return out.name


def probe_video(path):
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", path],
        capture_output=True, text=True, timeout=30, check=True,
    )
    metadata = json.loads(result.stdout)
    streams = metadata.get("streams", [])
    video = next((s for s in streams if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if video is None or not video.get("width") or not video.get("height"):
        raise ValueError("영상 해상도를 확인할 수 없습니다.")
    audio = next((s for s in streams if s["codec_type"] == "audio"), None)
    rotation = next(
        (d["rotation"] for d in video.get("side_data_list", []) if "rotation" in d),
        video.get("tags", {}).get("rotate", 0),
    )
    w, h = video["width"], video["height"]
    if round(float(rotation)) % 180 == 90:
        w, h = h, w
    duration = metadata.get("format", {}).get("duration", "0")
    return video, audio, w, h, float(duration) if duration != "N/A" else 0.0


def get_video_info(upload, cache, key):
    if key not in cache:
        path = None
        try:
            path = temp_upload(upload)
            _, _, w, h, duration = probe_video(path)
            cache[key] = (w, h, duration)
        except (OSError, ValueError, subprocess.SubprocessError):
            cache[key] = (0, 0, 0.0)
        finally:
            if path:
                os.remove(path)
    return cache[key]


def load_image(upload):
    upload.seek(0)
    with Image.open(upload) as original:
        return ImageOps.exif_transpose(original).copy()


def preview_image(img):
    small = img.copy()
    small.thumbnail(PREVIEW_MAX, Image.Resampling.LANCZOS)
    return small


def crop_image(img, fmt, position):
    w, h = img.size
    ratio = target_ratio(fmt)
    if abs(w/h - ratio) < .001:
        return img.copy()
    if w/h > ratio:
        new_w = round(h * ratio)
        x = 0 if position == "좌측" else w-new_w if position == "우측" else (w-new_w)//2
        return img.crop((x, 0, x+new_w, h))
    new_h = round(w/ratio)
    y = 0 if position == "상단" else h-new_h if position == "하단" else (h-new_h)//2
    return img.crop((0, y, w, y+new_h))


def pad_image(img, fmt, bg_color="검은색"):
    w, h = img.size
    ratio = target_ratio(fmt)
    if abs(w/h - ratio) < .001:
        return img.copy(), "여백 추가 불필요"
    if w/h > ratio:
        new_w, new_h, label = w, round(w/ratio), "상하 여백"
    else:
        new_w, new_h, label = round(h*ratio), h, "좌우 여백"
    canvas = Image.new("RGB", (new_w, new_h), "white" if bg_color == "흰색" else "black")
    x, y = (new_w-w)//2, (new_h-h)//2
    if img.mode == "RGBA":
        canvas.paste(img, (x, y), img)
    else:
        canvas.paste(img.convert("RGB"), (x, y))
    return canvas, label


def image_bytes(img, extension):
    out = BytesIO()
    if extension == ".png":
        img.save(out, "PNG", optimize=False)
        return out.getvalue(), ".png", "image/png"
    if extension == ".webp":
        img.save(out, "WEBP", lossless=True, quality=100, method=6)
        return out.getvalue(), ".webp", "image/webp"
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    img.save(out, "JPEG", quality=100, subsampling=0, optimize=False)
    return out.getvalue(), ".jpg", "image/jpeg"


def video_filter(w, h, fmt, mode, position="중앙", bg_color="검은색"):
    a, b = RATIOS[fmt]
    # Both dimensions must be even for browser-compatible YUV 4:2:0.
    if w * b == h * a and w % 2 == h % 2 == 0:
        return None
    a, b = 2 * a, 2 * b
    if mode == "crop":
        units = min(w // a, h // b)
        if units < 1:
            raise ValueError("선택한 비율로 크롭하기에는 영상 해상도가 너무 작습니다.")
        cw, ch = a * units, b * units
        x = {"좌측": 0, "우측": w - cw}.get(position, (w - cw) // 2)
        y = {"상단": 0, "하단": h - ch}.get(position, (h - ch) // 2)
        return f"crop={cw}:{ch}:{x}:{y}:exact=1"
    units = max(math.ceil(w / a), math.ceil(h / b))
    color = "white" if bg_color == "흰색" else "black"
    return f"pad={a * units}:{b * units}:(ow-iw)/2:(oh-ih)/2:{color}"


def transform_video(upload, fmt, mode, position, bg_color="검은색"):
    with tempfile.TemporaryDirectory() as directory:
        src = os.path.join(directory, "source" + os.path.splitext(upload.name)[1])
        dst = os.path.join(directory, "result.mp4")
        upload.seek(0)
        with open(src, "wb") as file:
            shutil.copyfileobj(upload, file, length=1024 * 1024)
        video, audio, w, h, _ = probe_video(src)
        if video.get("sample_aspect_ratio") not in (None, "N/A", "0:1", "1:1"):
            raise ValueError("픽셀 종횡비가 1:1인 영상만 해상도 조정 없이 변환할 수 있습니다.")
        filt = video_filter(w, h, fmt, mode, position, bg_color)
        cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-map", f"0:{video['index']}"]
        if filt:
            cmd += ["-vf", filt]
        if filt or (video.get("codec_name"), video.get("pix_fmt")) != ("h264", "yuv420p"):
            cmd += ["-c:v", "libx264", "-crf", "16", "-preset", "fast", "-threads", "2", "-pix_fmt", "yuv420p"]
        else:
            cmd += ["-c:v", "copy"]
        if audio:
            cmd += ["-map", f"0:{audio['index']}"]
            if audio.get("codec_name") == "aac" and audio.get("profile") == "LC":
                cmd += ["-c:a", "copy"]
            else:
                cmd += ["-c:a", "aac", "-b:a", "192k"]
        cmd += ["-movflags", "+faststart", dst]
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("영상 변환 시간이 5분을 초과했습니다.") from exc
        if result.returncode:
            raise RuntimeError((result.stderr or "FFmpeg 오류")[-1800:])
        _, _, rw, rh, _ = probe_video(dst)
        a, b = RATIOS[fmt]
        if rw * b != rh * a:
            raise RuntimeError(f"영상 결과가 목표 비율과 다릅니다. ({rw} × {rh})")
        with open(dst, "rb") as file:
            return file.read(), (w, h), (rw, rh)


def copy_button(value):
    data = json.dumps(value, ensure_ascii=False).replace("<", r"\u003c")
    components.html(f'''<button id="copy" style="width:100%;padding:11px;border:1px solid #ddd;border-radius:8px;background:white;cursor:pointer" onclick="copyText()">📋 검수 결과 복사</button>
    <script>async function copyText(){{let t={data};try{{await navigator.clipboard.writeText(t)}}catch(e){{let a=document.createElement('textarea');a.value=t;document.body.appendChild(a);a.select();let copied=document.execCommand('copy');a.remove();if(!copied){{document.getElementById('copy').innerText='복사 실패';return}}}}let b=document.getElementById('copy');b.innerText='✅ 복사 완료';setTimeout(()=>b.innerText='📋 검수 결과 복사',1500)}}</script>''', height=55)


@st.fragment
def validation_section():
    option = st.radio("검수할 유형을 선택하세요", ["이미지", "영상", "캐러셀"], horizontal=True, key="check_type")
    files = st.file_uploader(f"{option} 파일을 선택하세요", accept_multiple_files=True, key="check_uploader")
    if not files:
        st.session_state.pop("check_video_metadata", None)
        return
    results = []
    previous = st.session_state.get("check_video_metadata", {})
    metadata = {}
    for upload in files:
        ext = os.path.splitext(upload.name)[1].lower()
        if option == "이미지" or (option == "캐러셀" and ext in (".jpg", ".jpeg", ".png", ".webp")):
            try:
                with Image.open(upload) as img:
                    w, h = img.size
                    if img.getexif().get(274) in (5, 6, 7, 8):
                        w, h = h, w
                upload.seek(0)
                with Image.open(upload) as img:
                    img.verify()
                label = ratio_label(w, h)
                if matches_ratio(w, h, "4:5"):
                    results.append(f"✅ {upload.name}: 이상없음 ({w}x{h}, {label})")
                else:
                    results.append(f"❌ {upload.name}: 이미지 사이즈가 틀립니다. 4:5 사이즈로 수정이 필요합니다. (현재 {w}x{h}, {label})")
            except Exception:
                results.append(f"❌ {upload.name}: 파일을 읽는 중 오류가 발생했습니다.")
        elif option == "영상" or (option == "캐러셀" and ext in (".mp4", ".mov", ".avi")):
            key = file_identity(upload)
            if key in previous:
                metadata[key] = previous[key]
            w, h, _ = get_video_info(upload, metadata, key)
            if not w or not h:
                results.append(f"❌ {upload.name}: 영상 데이터를 읽을 수 없습니다.")
                continue
            label = ratio_label(w, h)
            if option == "영상":
                results.append(f"✅ {upload.name}: 이상없음 ({w}x{h}, {label})" if matches_ratio(w, h, "9:16") else f"⚠️ {upload.name}: 현재 사이즈가 {w}x{h} ({label})입니다. 9:16 사이즈가 아니므로, 그대로 진행 시 위아래가 잘려 업로드됩니다.")
            elif matches_ratio(w, h, "4:5"):
                results.append(f"✅ {upload.name}: 이상없음 ({w}x{h}, {label})")
            elif matches_ratio(w, h, "16:9"):
                results.append(f"❌ {upload.name}: 가로형(16:9) 영상입니다. 위아래 검은색 또는 흰색 바를 추가하여 4:5 비율로 수정 후 전달 부탁드립니다. (패스트페이퍼 수정 불가, 현재 {w}x{h})")
            else:
                results.append(f"⚠️ {upload.name}: 4:5 비율이 아닙니다. 그대로 진행 시 위아래가 잘릴 수 있습니다. (현재 {w}x{h}, {label})")
        else:
            results.append(f"❌ {upload.name}: 지원하지 않는 파일 형식입니다.")
    st.session_state["check_video_metadata"] = metadata
    text = "\n".join(results)
    st.code(text, language=None, wrap_lines=True)
    copy_button(text)


@st.fragment
def image_section(mode):
    crop = mode == "crop"
    prefix = "crop" if crop else "padding"
    st.header("✂️ 이미지 크롭" if crop else "⬜ 이미지 여백 추가")
    st.caption("원본 이미지를 확대/축소하지 않고 선택한 비율로 크롭합니다." if crop else "원본 이미지를 확대/축소하지 않고 선택한 색상의 여백을 추가합니다.")
    fmt = st.radio("변환할 이미지 비율", ["4:5", "9:16"], horizontal=True, key=f"{prefix}_format")
    files = st.file_uploader("크롭할 이미지를 선택하세요" if crop else "여백을 추가할 이미지를 선택하세요", type=IMAGE_TYPES, accept_multiple_files=True, key=f"{prefix}_uploader")
    bg_color = "검은색" if crop else st.radio("여백 색상", ["검은색", "흰색"], horizontal=True, key=f"{prefix}_color")
    hpos = vpos = "중앙"
    if crop:
        hpos = st.radio("좌우 크롭 기준", ["좌측", "중앙", "우측"], horizontal=True, key="image_crop_horizontal")
        vpos = st.radio("상하 크롭 기준", ["상단", "중앙", "하단"], horizontal=True, key="image_crop_vertical")
    key = f"{prefix}_prepared"
    if not files:
        st.session_state.pop(key, None)
        st.session_state.pop(f"{prefix}_zip", None)
        return
    signature = (fmt, hpos, vpos, bg_color, tuple(file_identity(f) for f in files))
    prepared = st.session_state.get(key)
    if prepared and prepared[0] != signature:
        st.session_state.pop(key)
        prepared = None

    prepare = st.button("다운로드 준비", key=f"{prefix}_prepare", use_container_width=True)
    outputs = {}
    names = set()
    columns = st.columns(min(3, len(files)))
    for i, upload in enumerate(files):
        with columns[i % len(columns)]:
            st.text(upload.name)
            try:
                with load_image(upload) as img:
                    w, h = img.size
                    if crop:
                        direction = hpos if w / h > target_ratio(fmt) else vpos
                        out = crop_image(img, fmt, direction)
                    else:
                        out, direction = pad_image(img, fmt, bg_color)
                    with out:
                        nw, nh = out.size
                        st.caption(f"{w} × {h} → {nw} × {nh} · {direction}")
                        with preview_image(out) as preview:
                            st.image(preview, use_container_width=True)
                        if prepare:
                            base, ext = os.path.splitext(os.path.basename(upload.name))
                            data, output_ext, mime = image_bytes(out, ext.lower())
                            suffix = "" if crop else ("_white_padding" if bg_color == "흰색" else "_black_padding")
                            stem = f"{base}_{fmt.replace(':', 'x')}{suffix}"
                            filename = f"{stem}{output_ext}"
                            duplicate = 2
                            while filename.casefold() in names:
                                filename = f"{stem}_{duplicate}{output_ext}"
                                duplicate += 1
                            names.add(filename.casefold())
                            outputs[i] = (filename, data, mime)
            except Exception as exc:
                st.error(f"이미지 처리 실패 · {exc}")
            current = outputs if prepare else prepared[1] if prepared else {}
            if i in current:
                filename, data, mime = current[i]
                st.download_button("다운로드", data, file_name=filename, mime=mime, key=f"{prefix}_download_{i}", on_click="ignore")

    zip_key = f"{prefix}_zip"
    if prepare:
        st.session_state[key] = (signature, outputs)
        st.session_state.pop(zip_key, None)
        if len(outputs) > 1:
            zbuf = BytesIO()
            with zipfile.ZipFile(zbuf, "w") as archive:
                for filename, data, _ in outputs.values():
                    archive.writestr(filename, data)
            st.session_state[zip_key] = zbuf.getvalue()
    elif not prepared:
        st.session_state.pop(zip_key, None)

    if zip_key in st.session_state:
        st.download_button(
            f"전체 다운로드 ({len(st.session_state[key][1])}개)",
            st.session_state[zip_key],
            file_name=f"{fmt.replace(':', 'x')}_{prefix}.zip",
            mime="application/zip",
            key=f"{prefix}_zip_download",
            on_click="ignore",
        )


@st.fragment
def video_section(mode):
    crop = mode == "crop"
    prefix = "video_crop" if crop else "video_padding"
    st.header("🎬 영상 크롭" if crop else "🎬 영상 여백 추가")
    st.caption("원본 영상을 확대/축소하지 않고 선택한 비율의 영역만 크롭합니다. 영상은 한 번에 1개씩 처리합니다." if crop else "원본 영상을 확대/축소하지 않고 선택한 색상의 여백을 추가하여 선택한 비율로 만듭니다. 영상은 한 번에 1개씩 처리합니다.")
    fmt = st.radio("변환할 영상 비율", ["4:5", "9:16"], horizontal=True, key=f"{prefix}_format")
    bg_color = "검은색" if crop else st.radio("여백 색상", ["검은색", "흰색"], horizontal=True, key=f"{prefix}_color")
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        st.error("ffmpeg와 ffprobe를 설치해야 합니다.")
        return
    upload = st.file_uploader("크롭할 영상을 선택하세요" if crop else "여백을 추가할 영상을 선택하세요", type=VIDEO_TYPES, key=f"{prefix}_uploader")
    metadata_key = f"{prefix}_metadata"
    result_key = f"{prefix}_result"
    if not upload:
        st.session_state.pop(metadata_key, None)
        st.session_state.pop(result_key, None)
        return
    identity = file_identity(upload)
    cache = st.session_state.get(metadata_key, {})
    if identity not in cache:
        cache = {}
    w, h, duration = get_video_info(upload, cache, identity)
    st.session_state[metadata_key] = cache
    if not w or not h:
        st.session_state.pop(result_key, None)
        st.error("영상 정보를 읽을 수 없습니다.")
        return
    st.caption(f"원본: {w} × {h} / {ratio_label(w,h)} / {duration:.1f}초")
    position = "중앙"
    if crop:
        if w/h > target_ratio(fmt):
            position = st.radio("크롭 기준", ["좌측", "중앙", "우측"], horizontal=True, key=f"{prefix}_horizontal")
        elif w/h < target_ratio(fmt):
            position = st.radio("크롭 기준", ["상단", "중앙", "하단"], horizontal=True, key=f"{prefix}_vertical")
        else:
            st.info(f"업로드한 영상이 이미 {fmt} 비율입니다.")
    else:
        direction = f"상하 {bg_color} 여백" if w/h > target_ratio(fmt) else f"좌우 {bg_color} 여백" if w/h < target_ratio(fmt) else "여백 추가 불필요"
        st.info(f"목표 비율: **{fmt}**  \n원본: **{w} × {h}**  \n적용 방식: **{direction}**")
    signature = (identity, fmt, position, bg_color)
    old_result = st.session_state.get(result_key)
    if old_result and old_result[0] != signature:
        st.session_state.pop(result_key)
    if st.button(f"🎬 {fmt} 영상 {'크롭' if crop else '여백 추가'} 시작", use_container_width=True, key=f"{prefix}_start"):
        try:
            with st.spinner("영상 변환 중..."):
                data, original, output = transform_video(upload, fmt, mode, position, bg_color)
            base = os.path.splitext(upload.name)[0]
            ending = "crop" if crop else ("white_padding" if bg_color == "흰색" else "black_padding")
            st.session_state[result_key] = (signature, data, f"{base}_{fmt.replace(':','x')}_{ending}.mp4", original, output)
        except Exception as e:
            st.session_state.pop(result_key, None)
            st.error("❌ 영상 변환 실패")
            st.caption(str(e))
    result = st.session_state.get(result_key)
    if result and result[0] == signature:
        st.success("✅ 영상 변환 완료")
        st.caption(f"원본: {result[3][0]} × {result[3][1]} → 결과: {result[4][0]} × {result[4][1]} / {ratio_label(*result[4])}")
        st.download_button("⬇️ 크롭 영상 다운로드" if crop else "⬇️ 여백 영상 다운로드", result[1], file_name=result[2], mime="video/mp4", use_container_width=True, key=f"{prefix}_download", on_click="ignore")


st.title("광고 소재 사이즈 검수")
tool = st.radio(
    "작업 선택",
    ("소재 검수", "이미지 크롭", "이미지 여백", "영상 크롭", "영상 여백"),
    horizontal=True,
    key="tool",
    label_visibility="collapsed",
)

if tool == "소재 검수":
    validation_section()
    with st.expander("광고 소재 가이드 및 전달 안내"):
        st.markdown("[광고 소재 가이드](https://fastpaepr.myportfolio.com/1696f1f311accb)")
        st.markdown(
            "- 다른 비율의 소재는 게재 시 일부가 잘릴 수 있습니다. 잘린 상태로 게재해도 괜찮다면 진행하셔도 됩니다.\n"
            "- 가로형 캐러셀 영상은 위아래 검은색 또는 흰색 여백을 추가한 4:5 영상으로 전달해 주세요. "
            "패스트페이퍼에서 별도로 영상을 수정하지 않습니다.\n"
            "- 해시태그는 `#광고`를 포함해 5개까지 사용하고, 추가 태그는 댓글에 작성해 주세요.\n"
            "- 릴스 소재가 여러 미디어에 노출되면 메타에서 추천하지 않는 게시글로 분류될 수 있습니다. 이미지 소재와 함께 캐러셀 형태를 권장합니다. 이 내용은 메타 가이드에 관한 안내입니다."
        )
elif tool == "이미지 크롭":
    image_section("crop")
elif tool == "이미지 여백":
    image_section("pad")
elif tool == "영상 크롭":
    video_section("crop")
else:
    video_section("pad")
