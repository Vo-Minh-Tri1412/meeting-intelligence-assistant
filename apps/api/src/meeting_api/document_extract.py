"""Extract bounded, location-aware text from one project document."""

import base64
import io
import json
import sys
import textwrap
import zipfile

from defusedxml.ElementTree import fromstring
from pypdf import PdfReader

MAX_TEXT_CHARS = 200_000
MAX_PAGE_COUNT = 200
MAX_CHUNK_CHARS = 1_000
MAX_CHUNKS = 512
MAX_XML_BYTES = 8 * 1024 * 1024
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class DocumentTooLong(ValueError):
    pass


def _pdf_pages(content: bytes):
    if not content.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF signature")
    pdf = PdfReader(io.BytesIO(content))
    if pdf.is_encrypted:
        raise ValueError("Encrypted PDF")
    if len(pdf.pages) > MAX_PAGE_COUNT:
        raise DocumentTooLong
    for page_num, page in enumerate(pdf.pages, 1):
        stream = page.get_contents()
        if stream and len(stream.get_data()) > MAX_XML_BYTES:
            raise DocumentTooLong
        yield page_num, page.extract_text()


def _word_paragraphs(content: bytes):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        if archive.getinfo("word/document.xml").file_size > MAX_XML_BYTES:
            raise DocumentTooLong
        with archive.open("word/document.xml") as xml:
            data = xml.read(MAX_XML_BYTES + 1)
    if len(data) > MAX_XML_BYTES:
        raise DocumentTooLong
    document = fromstring(data, forbid_dtd=True)
    body = document.find(f"{WORD}body")
    if body is None:
        raise ValueError("Missing Word document body")
    for paragraph_num, paragraph in enumerate(body.iter(f"{WORD}p"), 1):
        yield paragraph_num, "".join(node.text or "" for node in paragraph.iter(f"{WORD}t"))


def extract_document(content: bytes, extension: str) -> list[dict]:
    if extension == ".pdf":
        units, kind = _pdf_pages(content), "page"
    elif extension == ".docx":
        units, kind = _word_paragraphs(content), "paragraph"
    elif extension == ".txt":
        text = content.decode("utf-8-sig")
        if "\x00" in text:
            raise ValueError("Binary data in text file")
        units, kind = enumerate(text.splitlines(), 1), "line"
    else:
        raise ValueError("Unsupported file type")

    chunks = []
    buffer = ""
    size = 0
    start = end = 0

    def flush():
        if buffer:
            if len(chunks) == MAX_CHUNKS:
                raise DocumentTooLong
            chunks.append({"kind": kind, "start": start, "end": end, "text": buffer})

    for position, extracted in units:
        text = " ".join(extracted.split())
        size += len(text)
        if size > MAX_TEXT_CHARS:
            raise DocumentTooLong
        for part in textwrap.wrap(text, width=MAX_CHUNK_CHARS, break_on_hyphens=False):
            if buffer and (
                kind == "page" and position != end
                or len(buffer) + len(part) + 1 > MAX_CHUNK_CHARS
            ):
                flush()
                buffer = ""
            if not buffer:
                start = position
            buffer = f"{buffer}\n{part}" if buffer else part
            end = position
    flush()
    return chunks


def main():
    payload = json.load(sys.stdin.buffer)
    try:
        chunks = extract_document(base64.b64decode(payload["content"], validate=True), payload["extension"])
        result = {"chunks": chunks} if chunks else {"error": "empty"}
    except DocumentTooLong:
        result = {"error": "too_long"}
    except Exception:
        # Invalid/encrypted or truncated inputs can raise parser-specific exceptions.
        result = {"error": "unreadable"}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    main()
