import io
import zipfile

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from meeting_api.document_extract import extract_document


def test_extracts_pdf_text_with_page_numbers():
    writer = PdfWriter()
    for value in ("Draft schedule", "Testing starts Friday"):
        page = writer.add_blank_page(width=300, height=200)
        font = DictionaryObject({
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        })
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        })
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 20 150 Td ({value}) Tj ET".encode("ascii"))
        page[NameObject("/Contents")] = stream
    content = io.BytesIO()
    writer.write(content)

    assert extract_document(content.getvalue(), ".pdf") == [
        {"kind": "page", "start": 1, "end": 1, "text": "Draft schedule"},
        {"kind": "page", "start": 2, "end": 2, "text": "Testing starts Friday"},
    ]


def test_extracts_docx_and_utf8_text_with_locations():
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", """
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>Lịch kiểm thử</w:t></w:r></w:p>
            <w:p><w:r><w:t>Bắt đầu thứ Sáu</w:t></w:r></w:p>
          </w:body>
        </w:document>
        """.strip().encode("utf-8"))
    assert extract_document(content.getvalue(), ".docx") == [
        {"kind": "paragraph", "start": 1, "end": 2, "text": "Lịch kiểm thử\nBắt đầu thứ Sáu"},
    ]
    assert extract_document("\nLịch kiểm thử\n\nThứ Sáu".encode("utf-8-sig"), ".txt") == [
        {"kind": "line", "start": 2, "end": 4, "text": "Lịch kiểm thử\nThứ Sáu"},
    ]
