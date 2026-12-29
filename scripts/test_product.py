"""Offline integration checks against the built CLI, no external accounts."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile

sys.dont_write_bytecode = True
from test_pdf_citation import make_pdf

exe = Path(sys.argv[1]).resolve()


def uid():
    return str(uuid.uuid4())


def run(*args, data=None, fail=False, path=None):
    r = subprocess.run([exe, path or db, *args], input=json.dumps(data).encode(),
                       env={**os.environ, "GEWU_BACKUP_PASSWORD": "fixture-passphrase"},
                       capture_output=True, timeout=90)
    assert bool(r.returncode) == fail, (args, data, r.stderr, r.stdout)
    if not fail and r.stdout:
        return json.loads(r.stdout)


def query(op, **args):
    return run("query", data=dict(op=op, **args))


def write(op, key=None, fail=False, **args):
    return run("run", data=dict(request=key or uid(), command=dict(op=op, **args)), fail=fail)


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    db = root/"local"
    b = uid()
    write("apply", change=dict(op="create", id=b, book=b, title="Math", content=dict(kind="book")))
    config = dict(context_chars=4000, daily_reviews=10, autosave_ms=800)
    write("configure", book=b, config=config)
    assert query("settings", book=b) == config
    directory = root/"notes"
    directory.mkdir()
    md = directory/"Algebra.md"
    md.write_text("Algebra and numbers", encoding="utf8")
    n = run("vault", b, directory)[0]["id"]
    assert not run("vault", b, directory)
    write("apply", change=dict(op="edit", id=n, rev=1, text="Geometry"))
    assert run("vault", b, directory)[0]["state"] == "exported"
    assert md.read_text() == "Geometry"
    md.write_text("Number theory")
    assert run("vault", b, directory)[0]["state"] == "imported"
    md.write_text("concurrent")
    write("apply", change=dict(op="edit", id=n, rev=3, text="Prime numbers"))
    assert run("vault", b, directory)[0]["state"] == "conflict"
    assert md.read_text() == "concurrent"
    print("PASS settings, bidirectional vault, no overwrite on conflict", flush=True)

    def index(path):
        doc = uid()
        run("import", uid(), doc, b, path.name, path)
        run("extract", doc)
        return doc, query("parts", id=doc)

    pdf = root/"paper.pdf"
    make_pdf(pdf)
    paper, pages = index(pdf)
    assert len(pages) == 2 and "Standard error" in pages[1]["text"]
    write("annotate", id=paper, rev=1, part=1, quote="Standard error", comment="check")
    assert query("annotations", id=paper)[0]["comment"] == "check"
    for ext, items in [
        ("docx", {"word/document.xml":"<p><t>矩阵分解</t></p>"}),
        ("xlsx", {"xl/sharedStrings.xml":"<si><t>矩阵分解</t></si>",
                  "xl/worksheets/sheet1.xml":'<row><c r="A1" t="s"><v>0</v></c></row>'}),
        ("pptx", {"ppt/slides/slide1.xml":"<p><t>矩阵分解</t></p>"}),
    ]:
        path = root/("demo."+ext)
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
            for name, xml in items.items():
                z.writestr(name, xml)
        assert "矩阵分解" in index(path)[1][0]["text"]
    run("reindex")
    for text in ["矩阵分解", "矩阵"]:
        assert len(query("search", text=text)) == 3
    bib = root/"refs.bib"
    bib.write_text('@article{example, title={Calculus},author={Wang, A},year={2020},doi={10.1234/EX}}')
    assert index(bib)[1][0]["metadata"]["doi"] == "10.1234/ex"
    assert query("literature",text="10.1234/ex")[0]["fields"]["key"] == "example"
    assert len(query("graph",book=b)["nodes"])>=6
    print("PASS PDF, annotations, OOXML, BibTeX, DOI, rebuilt long/short search", flush=True)

    write("remember", book=b, name="format", body="short answers")
    source = dict(id=paper, rev=1, part=1)
    context = dict(sources=[dict(**source, quote="Standard error")], memories=["format"])
    preview = query("context", book=b, context=context)
    assert preview["evidence"]["sources"][0]["text"] == "Standard error"
    assert len(preview["digest"]) == 64
    write("embed", item=source, model="fixture", vector=[1,2])
    assert query("rank", text="error", model="fixture", vector=[2,4])[0]["id"] == paper
    print("PASS memory, selection and vector ranking", flush=True)

    def create(topic, exercise, requires=None):
        aid = uid()
        write("create_activity", key=aid, activity=dict(source=n, rev=4, topic=topic,
            requires=requires, prompt="Question", explanation="Evidence", exercise=exercise))
        return aid

    first = create("prime",dict(kind="multiple",choices=["2","3","4"],answers=[0,1]))
    second = create("next",dict(kind="fill",accepted=["5"]),"prime")
    multi = query("activity", id=first)
    assert multi["single_choice"] is False and "answers" not in multi["exercise"]
    assert "explanation" not in multi
    write("submit",activity=second,reply="5",fail=True)
    key = uid()
    for _ in range(2):
        assert write("submit",key=key,activity=first,reply=[1,0])["progress"]["streak"] == 1
    assert query("progress")["attempts"] == 1
    assert write("submit",activity=first,reply=[0,1])["progress"]["mastered"]
    assert query("schedule",book=b)[0]["id"] == second
    assert write("submit",activity=second,reply="5")["correct"]
    card=create("card",dict(kind="flashcard",back="Answer"))
    assert query("activity",id=card,reveal=True)["back"] == "Answer"
    poly=create("square",dict(kind="polynomial",coefficients=[0,0,1],x=3,tolerance=0.1))
    assert write("submit",activity=poly,reply=9)["correct"]
    assert query("plot",coefficients=[0,0,1],min=0,max=3,steps=3)[-1]==[3,9]
    print("PASS adaptive Studio, prerequisites, idempotent answers and polynomial experiment", flush=True)

    repo = root/"repo"
    receipt = run("incremental", repo)
    assert receipt["written"] > 0
    assert run("incremental",repo)["written"] == 0
    replica = root/"peer"
    run("restore-incremental", receipt["manifest"], path=replica)
    write("apply", change=dict(op="edit",id=n,rev=4,text="Updated prime numbers"))
    write("remember",book=b,name="format",body=None)
    assert run("merge-snapshot",receipt["manifest"])["changes"] == 0
    run("query",data=dict(op="context",book=b,context=context),fail=True)
    revision = run("incremental",repo)["manifest"]
    assert run("merge-snapshot",revision,path=replica)["state"] == "merged"
    assert run("merge-snapshot",revision,path=replica)["changes"] == 0
    run("query",path=replica,data=dict(op="context",book=b,context=context),fail=True)
    assert run("query",path=replica,data=dict(op="get",id=n))["rev"] == 5
    write("apply", change=dict(op="edit",id=n,rev=5,text="Another version"))
    run("run",path=replica,data=dict(request=uid(),command=dict(op="apply",change=dict(op="edit",id=n,rev=5,text="peer"))))
    assert run("merge-snapshot",run("incremental",repo)["manifest"],path=replica)["state"]=="conflict"
    assert run("query",path=replica,data=dict(op="get",id=n))["content"]["text"] == "peer"
    manifest=Path(revision)
    manifest.write_bytes(manifest.read_bytes()[:-1])
    run("restore-incremental",manifest,path=root/"broken",fail=True)
    assert not (root/"broken").exists()
    print("PASS encrypted incremental snapshots, repeat merge, divergent histories and tamper",flush=True)

    methods = [("initialize",{}),("tools/list",{}),
               ("tools/call",dict(name="read_note",arguments=dict(id=n))),
               ("tools/call",dict(name="read_note",arguments=dict(id=uid()))),
               ("tools/call",dict(name="run",arguments={}))]
    payload="".join(json.dumps(dict(jsonrpc="2.0",id=i,method=m,params=p))+"\n" for i,(m,p) in enumerate(methods))
    lines=subprocess.check_output([exe,db,"mcp",b],input=payload,text=True,timeout=10).splitlines()
    replies=[json.loads(line)["result"] for line in lines]
    assert not replies[2]["isError"] and replies[3]["isError"] and replies[4]["isError"]
    print("PASS scoped MCP read, unknown and write tools denied",flush=True)
    if all(shutil.which(tool) for tool in ("ffmpeg","ffprobe","espeak-ng")):
        for ext in ["wav","mp4"]:
            output=root/("demo."+ext)
            run("media",n,"en",output)
            streams=subprocess.check_output(["ffprobe","-v","error","-show_entries","stream=codec_type","-of","json",output])
            assert {s["codec_type"] for s in json.loads(streams)["streams"]}==({"audio","video"} if ext=="mp4" else {"audio"})
        print("PASS offline audio and video streams")
    else:
        print("SKIP media requires espeak-ng, ffmpeg and ffprobe")
