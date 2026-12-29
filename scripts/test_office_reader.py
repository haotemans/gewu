#!/usr/bin/env python3
"""Local Office display, stable citations, range limits and restricted image sources."""
from base64 import b64decode
import http.client
import io
import json
from pathlib import Path
import sys
import tempfile
import zipfile

from test_workbench_layout import CLIENT, HOST, PORT, credentials, expect, fresh, profile, workbench

PNG = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


def upload(book, title, h, entries):
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, body in entries.items():
            archive.writestr(name, body)
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    try:
        conn.request("POST", f"/ui/import/{book}/{title}", raw.getvalue(),
                     {**h, "Content-Type": "application/octet-stream"})
        result = json.loads(conn.getresponse().read())
        assert result["indexed"], result
        return result["id"]
    finally:
        conn.close()


def verify(binary, root):
    db = root / "reader.sqlite"
    env = profile(root / "profile")
    book = fresh()
    with workbench(binary, db, env) as session:
        h = credentials(session)

        def apply(**change):
            return expect("run", dict(request=fresh(), command=dict(op="apply", change=change)), h)

        apply(op="create", id=book, book=book, title="课堂资料", content=dict(kind="book"))

        def page(doc, part=0, count=1, expected=200):
            return expect("office", dict(book=book, id=doc, rev=1, part=part, count=count), h, expected)

        word = upload(book, "styled.docx", h, {
            "word/document.xml": """<document xmlns:r="r"><body>
                <p><pPr><pStyle val="heading"/></pPr><r><t>考点</t></r></p>
                <p><pPr><numPr><numId val="3"/></numPr><shd fill="ECF3FF"/></pPr><r><t>一</t></r>
                <r><rPr><color val="0033EE"/><u val="single"/></rPr><t>中🙂</t></r></p>
                <p><pPr><numPr><numId val="3"/></numPr></pPr><r><t>二</t></r></p>
                <p><r><drawing><extent cx="952500" cy="476250"/><blip r:embed="img"/></drawing></r></p>
                <p><r><drawing><blip r:embed="external"/></drawing></r></p>
                <tbl><tblGrid><gridCol w="150"/><gridCol w="300"/></tblGrid>
                <tr><tc><tcPr><gridSpan val="2"/><shd fill="BBCDEE"/></tcPr><p><r><t>表格</t></r></p></tc></tr></tbl>
                <del><p><r><t>deleted</t></r></p></del>
            </body></document>""",
            "word/styles.xml": """<styles><style styleId="heading"><name val="Heading 2"/><basedOn val="base"/>
            <pPr><jc val="center"/></pPr></style><style styleId="base"><rPr><sz val="32"/><b/></rPr></style></styles>""",
            "word/media/test.png": PNG,
            "word/_rels/document.xml.rels": """<Relationships>
            <Relationship Id="img" Target="media/test.png"/>
            <Relationship Id="external" TargetMode="External" Target="https://invalid.example/image.jpg"/>
            </Relationships>""",
        })
        ref = dict(id=word, book=book, rev=1, part=0, count=8)
        expect("office", ref, CLIENT, 412)
        for bad in (dict(rev=2), dict(book=fresh()), dict(count=65), dict(part=100), dict(path="other")):
            expect("office", {**ref, **bad}, h, 409)
        view = expect("office", ref, h)
        job = dict(id=word, book=book, rev=1, local_print=True, index=0)
        expect("office-print", job, CLIENT, 412)
        for bad in (dict(local_print=False), dict(rev=2), dict(index=100001), dict(path="elsewhere")):
            expect("office-print", {**job, **bad}, h, 409)
        paragraphs = view["paragraphs"]
        assert [p["part"] for p in paragraphs] == list(range(6))
        assert paragraphs[0]["level"] == 2 and paragraphs[0]["size"] == 16
        assert paragraphs[0]["bold"] and paragraphs[0]["align"] == "center"
        assert paragraphs[1]["runs"] == [dict(start=3, end=10, underline=True, color="#0033EE")]
        assert paragraphs[1]["fill"] == "#ECF3FF"
        assert page(word, 2)["paragraphs"][0]["marker"] == "2."
        assert paragraphs[3]["pictures"][0]["width"] == 100
        assert len(view["assets"]) == 1 and b64decode(view["assets"][0].split(",")[1]) == PNG
        assert view["omitted"] == 1 and not paragraphs[4]["pictures"]
        assert paragraphs[5]["cellFill"] == "#BBCDEE" and paragraphs[5]["columns"] == [150, 300]
        assert "https:" not in str(view) and "deleted" not in str(view)
        assert not page(word)["assets"]
        index = expect("query", dict(op="parts", id=word), h)
        assert index[1]["text"] == "一中🙂" and index[5]["metadata"]["cell"]["span"] == 2
        assert "base64" not in str(index)

        math = upload(book, "math.docx", h, {
            "word/document.xml": """<document xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
            <body><p><r><t>分式</t></r><m:oMath><m:f>
            <m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>x</m:t></m:r></m:den>
            </m:f></m:oMath></p></body></document>""",
        })
        formula = expect("query", dict(op="parts", id=math), h)[0]
        assert formula["text"] == r"分式$\frac{1}{x}$", formula
        span = next(run for run in page(math)["paragraphs"][0]["runs"] if run.get("math"))
        assert span["start"] == 6 and span["end"] == len(formula["text"].encode())
        assert any(r.get("math") and r["start"] == span["start"] and r["end"] == span["end"]
                   for r in formula["metadata"]["runs"])

        ppt = upload(book, "deck.pptx", h, {
            "ppt/presentation.xml": """<presentation xmlns:r="r"><sldIdLst>
            <sldId id="33" r:id="b"/><sldId id="45" r:id="a"/></sldIdLst><sldSz cx="12192000" cy="6858000"/></presentation>""",
            "ppt/_rels/presentation.xml.rels": """<Relationships>
            <Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide5.xml"/></Relationships>""",
            "ppt/slides/slide1.xml": "<sld><p><t>second</t></p></sld>",
            "ppt/slides/slide5.xml": """<sld xmlns:r="r"><cSld><bg><bgPr><solidFill><srgbClr val="123456"/></solidFill></bgPr></bg>
            <spTree><sp><spPr><xfrm><off x="127000" y="254000"/><ext cx="7620000" cy="1270000"/></xfrm>
            <solidFill><srgbClr val="00FF00"/></solidFill></spPr>
            <txBody><p><r><rPr sz="2200" b="1"/><t>first</t></r></p></txBody></sp>
            <pic><blipFill><blip r:embed="logo"/></blipFill><spPr>
            <xfrm><off x="0" y="0"/><ext cx="300000" cy="300000"/></xfrm></spPr></pic></spTree></cSld></sld>""",
            "ppt/slides/_rels/slide5.xml.rels": '<Relationships><Relationship Id="logo" Target="../media/test.png"/></Relationships>',
            "ppt/media/test.png": PNG,
        })
        slide = page(ppt, 1)
        assert [i["part"] for i in slide["tabs"]] == [1, 0]
        ref = dict(book=book, id=ppt, rev=1)
        expect("office-order", ref, CLIENT, 412)
        for bad in (dict(rev=2),dict(book=fresh()),dict(id=word)):
            expect("office-order", {**ref, **bad}, h, 409)
        assert expect("office-order", ref, h) == slide["tabs"]
        assert slide["width"] == 960 and slide["height"] == 540 and slide["fill"] == "#123456"
        shape, picture = slide["shapes"]
        assert shape["x"] == 10 and shape["y"] == 20 and shape["fill"] == "#00FF00"
        assert shape["lines"][0]["size"] == 22 and shape["lines"][0]["bold"]
        assert picture["asset"] == 0 and len(slide["assets"]) == 1
        page(ppt, 2, expected=409)
        sheet = upload(book, "grades.xlsx", h, {
            "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="高数" r:id="s"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="s" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
            "xl/styles.xml": """<styleSheet><fonts><font/><font><b/></font></fonts>
            <cellXfs><xf/><xf fontId="1" numFmtId="10"/><xf numFmtId="14"/></cellXfs></styleSheet>""",
            "xl/worksheets/sheet2.xml": """<worksheet><cols><col min="1" max="2" width="25"/></cols>
            <sheetData><row><c r="A1" s="1"><f>DO_NOT_EVALUATE()</f><v>0.85</v></c>
            <c r="B1" s="2"><v>45567</v></c></row></sheetData>
            <mergeCells><mergeCell ref="B1:C1"/></mergeCells></worksheet>""",
        })
        grid = page(sheet)
        assert grid["tabs"][0]["label"] == "高数" and grid["merged"] == ["B1:C1"]
        assert grid["cells"]["A1"]["formula"] and "DO_NOT" not in str(grid)
        assert grid["styles"][1]["format"]["kind"] == "percent" and grid["styles"][1]["bold"]
        assert grid["styles"][2]["format"]["kind"] == "date"
        for source, part, text, label in [(ppt, 1, "first", "幻灯片 1"), (sheet, 0, "A1=0.85", "工作表 · 高数")]:
            quote = dict(id=source, rev=1, part=part, quote=text)
            plan = dict(book=book, source=quote, title="笔记", memo="", include_quote=True)
            preview = expect("query", dict(op="reading_note_preview", request=fresh(), plan=plan), h)
            assert label in preview["markdown"], preview
        apply(op="archive", id=word, rev=1, archived=True)
        page(word, expected=409)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        verify(Path(sys.argv[1]).resolve(), Path(tmp))
    print("PASS: Word styles, lists, pictures, layout and identity, slide order, sheet naming and cached formula formats")
