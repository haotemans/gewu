#!/usr/bin/env python3
"""Offline integration smoke: real PDF text geometry via Poppler, not a production adapter."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

QUOTE = "Standard error follows the\nsample size."


def make_pdf(path, suffix="", repeated=False):
    def stream(x, y):
        def block(left, bottom):
            return (f"BT /F1 16 Tf {left} {bottom} Td (Standard error follows the) "
                    "Tj 0 -24 Td (sample size.) Tj ET\n")
        data = (block(x, y) + (block(x + 45, y - 110) if repeated else "")).encode()
        return f"<< /Length {len(data)} >>\nstream\n".encode() + data + b"endstream"

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        stream(40, 720),
        stream(160, 550),
    ]
    pdf = bytearray(b"%PDF-1.4\n" + f"% synthetic fixture {suffix}\n".encode())
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(pdf)
    pdf += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    pdf += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets[1:])
    pdf += f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(pdf)


def extract_pages(pdf):
    xml = subprocess.check_output(["pdftotext", "-bbox-layout", str(pdf), "-"])
    root = ET.fromstring(xml)
    pages = []
    for index, page in enumerate(root.findall(".//{*}page")):
        height = float(page.attrib["height"])
        lines, rects = [], []
        for line in page.findall(".//{*}line"):
            lines.append(" ".join(word.text for word in line.findall("{*}word")))
            attrs = line.attrib
            rects.append(dict(left=float(attrs["xMin"]), bottom=height - float(attrs["yMax"]),
                              right=float(attrs["xMax"]), top=height - float(attrs["yMin"])))
        pages.append(dict(page_index=index, quote="\n".join(lines), rects=rects))
    return pages


def main():
    runner = str(Path(sys.argv[1]).resolve())
    with tempfile.TemporaryDirectory(prefix="gewu-test-") as directory:
        root = Path(directory)
        workspace = root / "before"
        workspace.mkdir()
        pdf = workspace / "样本 (A)#.pdf"
        make_pdf(pdf)
        pages = extract_pages(pdf)
        assert len(pages) == 2
        assert pages[0]["quote"] == pages[1]["quote"] == QUOTE
        assert len(pages[1]["rects"]) == 2 and pages[0]["rects"] != pages[1]["rects"]

        selection = workspace / "selection.json"
        record = workspace / "citation.json"
        selection.write_text(json.dumps(pages[1]), encoding="utf-8")
        args = [runner, "capture", str(pdf), str(selection), str(record)]
        markdown = subprocess.check_output(args, encoding="utf-8")
        assert "> Standard error follows the\n> sample size\\.\n" in markdown
        assert "./%E6%A0%B7%E6%9C%AC%20%28A%29%23.pdf#page=2" in markdown
        (workspace / "note.md").write_text(markdown, encoding="utf-8")
        original_record = record.read_bytes()
        duplicate = subprocess.run(args, capture_output=True)
        assert duplicate.returncode and record.read_bytes() == original_record

        moved = root / "after"
        shutil.move(workspace, moved)
        pdf = moved / pdf.name
        record = moved / record.name
        args = [runner, "resolve", str(pdf), str(record)]
        # New process after moving the whole workspace, no in-memory state.
        reopened = json.loads(subprocess.check_output(args, encoding="utf-8"))
        assert reopened == pages[1] and reopened != pages[0]
        # Change the bytes without changing any text or the path.
        make_pdf(pdf, suffix="new-revision")
        assert extract_pages(pdf) == pages
        rejected = subprocess.run(args, capture_output=True, text=True)
        assert rejected.returncode and not rejected.stdout and "source changed" in rejected.stderr
        assert (moved / "note.md").read_text(encoding="utf-8") == markdown
    print("PASS: real two-page PDF, duplicate quote, two rectangles, save/restart/move, stale source rejected")


if __name__ == "__main__":
    main()
