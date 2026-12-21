"""Deliver the aspect ratio the user chose when the provider only renders a nearby canvas (#268, #295).

GPT-Image renders 1024x1024, 1024x1536 and 1536x1024, so a 4:5 request is sent (and priced) at
1024x1536, which is 2:3. Meta's feed shows a portrait image up to 4:5 and crops anything taller, so a
headline near the top of a 2:3 picture could be cut there.

#268 kept the central 4:5 of the canvas and asked the model to keep its text inside it. The model still
put headlines at the very top, and the crop cut them off (#295). So nothing is cut any more: the whole
canvas is scaled into the chosen ratio and the space left over is filled with the same picture, blurred
(``fit``). The model is told so (``note``), which also keeps it from drawing margins of its own when a
padded ad comes back as a reference image. The provider's own size, the hash of its bytes and where its
picture sits in the delivered image are recorded as evidence next to the stored image.

Of the providers whose canvas is known beforehand, only the pairs in ``RENDERED_CANVAS`` are fitted
(``plan``). Other providers render the ratio they are asked for, other GPT-Image ratios keep the provider's
canvas, and image-tool edits are already resized to their source by ``image_tools.finish``.

Providers in ``FIT_TO_OUTPUT`` (Mage, #365; Krea, #368) do not promise their pixels: the returned image is measured and fitted
(``plan_for_output``) only when it is more than ``RATIO_TOLERANCE`` off the chosen ratio.
"""
from __future__ import annotations

import hashlib
import io
from dataclasses import dataclass

from PIL import Image, ImageFilter

POLICY = "blur-pad-v1"

#: (provider, chosen aspect ratio) -> the canvas the provider renders for it (as sent and priced).
RENDERED_CANVAS: dict[tuple[str, str], tuple[int, int]] = {("openai", "4:5"): (1024, 1536)}

#: Providers whose pixel size is not known beforehand: the image that came back is measured (#365).
FIT_TO_OUTPUT = frozenset({"mage", "krea"})

#: An output whose ratio is within this fraction of the chosen one is delivered as it came.
RATIO_TOLERANCE = 0.01

#: How much the margins are blurred, in pixels of the delivered image.
BLUR_RADIUS = 32


@dataclass(frozen=True)
class CanvasFit:
    aspect_ratio: str
    canvas: tuple[int, int]
    #: The delivered image: the largest ``aspect_ratio`` area of the canvas's size.
    size: tuple[int, int]


def _ratio(aspect_ratio: str) -> tuple[int, int]:
    width, height = aspect_ratio.split(":")
    return int(width), int(height)


def _central(size: tuple[int, int], aspect_ratio: str) -> tuple[int, int]:
    """The largest ``aspect_ratio`` area inside ``size``."""
    width, height = size
    rw, rh = _ratio(aspect_ratio)
    if width * rh > height * rw:
        return round(height * rw / rh), height
    return width, round(width * rh / rw)


def _contained(size: tuple[int, int], frame: tuple[int, int]) -> tuple[int, int]:
    """``size`` scaled to fit whole inside ``frame``."""
    scale = min(frame[0] / size[0], frame[1] / size[1])
    return round(size[0] * scale), round(size[1] * scale)


def plan(provider: str | None, aspect_ratio: str | None, image_tool: dict | None = None) -> CanvasFit | None:
    """The fit a generation needs, or ``None`` when the provider's output is delivered as it comes."""
    if image_tool:
        return None
    canvas = RENDERED_CANVAS.get((provider or "", aspect_ratio or ""))
    if canvas is None:
        return None
    return CanvasFit(aspect_ratio, canvas, _central(canvas, aspect_ratio))


def plan_for_output(provider: str | None, aspect_ratio: str | None, content: bytes,
                    image_tool: dict | None = None) -> CanvasFit | None:
    """The fit for a provider that does not promise its pixels, from the image it returned, else ``None``."""
    if image_tool or provider not in FIT_TO_OUTPUT or not aspect_ratio:
        return None
    try:
        with Image.open(io.BytesIO(content)) as image:
            size = image.size
    except Exception:
        # Not an image: the output validation after the fit reports it as it does for every provider.
        return None
    rw, rh = _ratio(aspect_ratio)
    wanted = rw / rh
    if abs(size[0] / size[1] - wanted) / wanted <= RATIO_TOLERANCE:
        return None
    return CanvasFit(aspect_ratio, size, _central(size, aspect_ratio))


def note(fit: CanvasFit) -> str:
    """The frame the image model is told about: all of its canvas is kept, with blurred margins added."""
    (cw, ch), (w, h) = fit.canvas, fit.size
    iw, ih = _contained(fit.canvas, fit.size)
    sides = "left and right" if iw < w else "top and bottom"
    return (f"Frame: the final ad is {fit.aspect_ratio}. The whole canvas ({cw}x{ch}) is kept: it is scaled to "
            f"{iw}x{ih} and placed in the middle of a {w}x{h} image, and the same picture, blurred, fills the "
            f"margins at the {sides}. Compose for the whole canvas. "
            "Do not draw margins, borders or blurred bands yourself.")


def _padded(image: Image.Image, size: tuple[int, int]) -> tuple[Image.Image, list[int]]:
    """``image`` whole in the middle of ``size``, the rest filled with the same picture blurred."""
    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGBA" if "transparency" in image.info or image.mode in ("LA", "PA") else "RGB")
    width, height = size
    inner = _contained(image.size, size)
    left, top = (width - inner[0]) // 2, (height - inner[1]) // 2
    cover_scale = max(width / image.width, height / image.height)
    cover = image.resize((max(width, round(image.width * cover_scale)), max(height, round(image.height * cover_scale))),
                         Image.LANCZOS)
    x, y = (cover.width - width) // 2, (cover.height - height) // 2
    padded = cover.crop((x, y, x + width, y + height)).filter(ImageFilter.GaussianBlur(BLUR_RADIUS))
    padded.paste(image.resize(inner, Image.LANCZOS), (left, top))
    return padded, [left, top, left + inner[0], top + inner[1]]


def fit(content: bytes, planned: CanvasFit) -> tuple[bytes, dict]:
    """The provider's whole image in ``planned.aspect_ratio`` at ``planned.size``, in the provider's format.

    Computed from the image actually returned, not from the canvas that was asked for; an image already in
    the ratio is kept byte for byte."""
    with Image.open(io.BytesIO(content)) as image:
        image.load()
        source_format = image.format
        provider_size = image.size
        if _central(provider_size, planned.aspect_ratio) == provider_size:
            output, size, box = content, provider_size, [0, 0, *provider_size]
        else:
            size = planned.size
            padded, box = _padded(image, size)
            buffer = io.BytesIO()
            if source_format == "PNG":
                padded.save(buffer, format="PNG")
            elif source_format in ("JPEG", "WEBP"):
                padded.save(buffer, format=source_format, quality=95)
            else:
                raise ValueError("unsupported provider output")
            output = buffer.getvalue()
    return output, {"policy": POLICY, "aspect_ratio": planned.aspect_ratio,
                    "provider_width": provider_size[0], "provider_height": provider_size[1],
                    "width": size[0], "height": size[1], "content_box": box,
                    "provider_output_sha256": hashlib.sha256(content).hexdigest()}
