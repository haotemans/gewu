#!/usr/bin/env python3
"""Real import, local selection, loopback four-role review and persistent study pack."""
import http.client
import json
from pathlib import Path
import sys
import tempfile
import time

from test_office_reader import upload
from test_pdf_citation import make_pdf
from test_reader_agent import model_server
from test_workbench_layout import CLIENT, HOST, PORT, credentials, expect, fresh, profile, workbench

COUNTED = "请出一道三选一，另列出三项带期限的待办"


def documents(book, h, root):
    doc = upload(book, "notes.docx", h, {
        "word/document.xml": "<document><body>" +
        "".join(f"<p><r><t>主题 {i} 的摘要</t></r></p>" for i in range(30)) +
        "<p><r><t>抽样误差与样本量有关。</t></r></p></body></document>",
    })
    ppt = upload(book, "lesson.pptx", h, {
        "ppt/slides/slide1.xml": "<sld><p><t>导入</t></p></sld>",
        "ppt/slides/slide2.xml": "<sld><p><t>对照试验需要控制变量。</t></p></sld>",
    })
    xls = upload(book, "observations.xlsx", h, {
        "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="目录" r:id="s1"/>'
                           '<sheet name="实验班" r:id="s2"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="s1" Target="worksheets/sheet1.xml"/>'
                                      '<Relationship Id="s2" Target="worksheets/sheet2.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": '<worksheet><row><c r="A1"><v>目录</v></c></row></worksheet>',
        "xl/worksheets/sheet2.xml": '<worksheet><sheetData>' +
        "".join(f'<row><c r="A{i}"><v>{a}</v></c><c r="B{i}"><v>{b}</v></c><c r="C{i}"><v>{c}</v></c></row>'
                for i, (a, b, c) in enumerate([("小组", "人数", "均分"), ("甲组", 37, 85.5), ("乙组", 61, 89)], 1)) +
        '</sheetData></worksheet>',
    })
    path = root / "paper.pdf"
    make_pdf(path)
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    try:
        conn.request("POST", f"/ui/import/{book}/paper.pdf", path.read_bytes(),
                     {**h, "Content-Type": "application/octet-stream"})
        data = json.loads(conn.getresponse().read())
        assert data["indexed"], data
        return [doc, ppt, xls, data["id"]]
    finally:
        conn.close()


def review(request):
    """Derive all citations from the actual request. Includes later pages and sheets."""
    rows = request["evidence"]["sources"]

    def number(suffix):
        return max(i for i, row in enumerate(rows, 1) if row["title"].endswith(suffix))

    def point(label, suffix):
        n = number(suffix)
        row = rows[n - 1]
        return dict(label=label, source=n, quote=row["text"], detail="依据 " + row["title"])

    chart = [dict(label=row.split("=")[1].split("\t")[0], source=number("xlsx"), quote=row.strip(),
                  number=row.split("=")[2].split("\t")[0])
             for row in rows[number("xlsx") - 1]["text"].splitlines()[1:]]
    pack = dict(title="实验小组与抽样", summary="取自本次研究资料。", layout="map",
                points=[point("抽样", "docx"), point("控制变量", "pptx"), point("组别", "xlsx"),
                        point("标准误", "pdf")],
                chart=dict(title="参与人数", unit="", items=chart),
                checklist=[dict(point=1, task="复述抽样误差与样本量的关系"),
                           dict(point=2, task="核对 [变量](#gewu-reading-forged)")],
                questions=[dict(point=3, prompt="甲组人数是多少？", choices=["61", "37", "98"], answer=1,
                                explanation="实验班 B2 是 37。"),
                           dict(point=2, prompt="对照试验需要什么？", choices=["控制变量", "改变全部条件"],
                                answer=0, explanation="参见第二张幻灯片。")])
    goal = request["instruction"].splitlines()[0]
    if goal == "sheet column":
        pack["chart"] = dict(source=number("xlsx"), column="B")
        pack["questions"][0]["prompt"] += "\nA. `61`\nB. 37\nC. 98"
        for p in pack["points"]:
            del p["quote"]
    elif goal == "bad data":
        chart[0]["number"] = "7"
    elif goal == "bad source":
        pack["points"][0]["source"] = 999
    elif goal == "unescaped":
        return json.dumps(pack, ensure_ascii=False).replace(
            pack["summary"], '原文"Some students may benefit"里的限定词')
    elif goal == "bad quote":
        pack["points"][0]["quote"] = "不存在的原文"
    elif goal == "bad quiz":
        pack["questions"][0]["answer"] = 8
    elif goal == COUNTED:
        pack["questions"][0]["explanation"] = "选项 B 准确。A 是乙组人数，C 是总人数，D 也不是甲组人数。"
    return "```json\n" + json.dumps(pack, ensure_ascii=False) + "\n```"


def verify(binary, root):
    db, env = root / "pack.sqlite", profile(root / "profile")
    book = fresh()
    with model_server() as (server, calls, _), workbench(binary, db, env) as session:
        server.review = review
        h = credentials(session)
        expect("ai-config", dict(op="save", provider="openai", model="fixture",
                                 base_url=f"http://{HOST}:{server.server_port}/v1"), h)

        def run(status=200, **command):
            return expect("run", dict(request=fresh(), command=command), h, status)

        def apply(**change):
            return run(op="apply", change=change)

        apply(op="create", book=book, id=book, title="测试", content=dict(kind="book"))
        ids = documents(book, h, root)
        secret = fresh()
        apply(op="create", book=book, id=secret, title="private", content=dict(kind="note", text="unsent"))
        query = dict(op="study_sources", book=book, documents=[dict(id=i, rev=1) for i in ids])
        expect("query", query, CLIENT, 412)
        expect("query", dict(query, book=fresh()), h, 409)
        selected = query["documents"]
        for invalid in [[selected[0]] * 2, [dict(id=ids[2], rev=2)], selected * 5]:
            expect("query", dict(query, documents=invalid), h, 409)
        expect("query", dict(query, limit=3), h, 409)
        expect("query", dict(query, limit=65), h, 409)
        selection = expect("query", query, h)
        sources = selection["sources"]
        assert [v["included"] for v in selection["coverage"]] == [31, 2, 2, 2], selection
        assert len(sources) == 37 and not calls
        assert "抽样误差" in sources[30]["quote"] and "对照试验" in sources[32]["quote"]
        assert "乙组" in sources[34]["quote"] and "sample size" in sources[36]["quote"]
        assert len(expect("query", dict(query, limit=16), h)["sources"]) <= 16
        reduced = expect("query", dict(query, limit=4, focus="抽样误差"), h)
        assert reduced["sources"][0]["part"] == 30
        body = dict(book=book, context=dict(sources=sources), prompt="基于四份资料对比小组。" + "列出依据和数字。" * 12 + "写出结论。", study_pack=True)
        expect("preview", body, h, 409)
        expect("agent-preview", dict(body, study_pack=False), h, 409)
        # Dedicated providers must never receive a key originally saved
        # under a custom endpoint, or permit endpoint replacement.
        sn = dict(op="save", provider="sensenova", model="sensenova-6.8-flash-lite")
        expect("ai-config", dict(sn, base_url="https://example.org/v1"), h, 409)
        status = expect("ai-config", sn, h)
        shown = expect("agent-preview", body, h)
        assert shown["endpoint"] == status["endpoint"] == "https://token.sensenova.cn/v1/chat/completions"
        assert shown["ready"] == status["has_key"] and "api_key" not in str(shown)
        assert "local_study_minutes" not in shown
        expect("agent-preview", dict(body, slow_local=True), h, 409)
        expect("ai-config", dict(op="save", provider="openai", model="fixture",
                                 base_url=f"http://{HOST}:{server.server_port}/v1"), h)
        expect("agent-start", dict(request=shown["request"], allow_cloud=True), h, 409)
        assert not calls

        regular = dict(body, context=dict(sources=sources[:1]), study_pack=False)
        expect("agent-preview", dict(regular, slow_local=True), h, 409)
        expect("agent-preview", dict(body, slow_local=900), h, 409)
        expect("agent-preview", dict(regular, structured=True), h, 409)
        expect("agent-preview", dict(body, structured=1), h, 409)
        expect("agent-preview", dict(body, response_format={"type": "json_schema"}), h, 409)
        standard = expect("agent-preview", body, h)
        assert standard["local_study_minutes"] == 5 and "response_format" not in standard
        counted = expect("agent-preview", dict(body, prompt=COUNTED), h)
        assert counted["requested_tasks"] == 3 and "response_format" not in counted
        assert "requested_tasks" not in standard and not calls
        expect("agent-start", dict(request=standard["request"], structured=True, allow_cloud=True), h, 409)
        expect("agent-start", dict(request=standard["request"], slow_local=True, allow_cloud=True), h, 409)

        def generate(goal, state="done"):
            start = len(calls)
            server.reject_format = goal == "reject schema"
            structured = server.reject_format or goal in [COUNTED, "unescaped", "bad quote", "sheet column"]
            formats = len(server.formats)
            extended = goal == body["prompt"]
            before = int(time.time())
            shown = expect("agent-preview", dict(body, prompt=goal, slow_local=extended, structured=structured), h)
            assert ("response_format" in shown) == structured
            if structured:
                fmt = shown["response_format"]
                assert fmt["type"] == "json_schema" and fmt["json_schema"]["strict"]
                assert all(uid not in str(fmt) for uid in ids)
                schema = fmt["json_schema"]["schema"]
                assert set(schema["properties"]) == set(schema["required"])
                assert schema["additionalProperties"] is False
                charts = schema["properties"]["chart"]["anyOf"]
                assert len(charts) == 2 and charts[1] == {"type": "null"}
                assert charts[0]["properties"]["source"]["enum"] == [35]
                assert charts[0]["properties"]["column"]["enum"] == ["B", "C"]
                fields = schema["properties"]["questions"]["items"]["properties"]
                checklist = schema["properties"]["checklist"]
                if goal == COUNTED:
                    assert shown["requested_choices"] == 3
                    assert shown["requested_tasks"] == 3
                    assert checklist["minItems"] == checklist["maxItems"] == 3
                    assert fields["choices"]["minItems"] == fields["choices"]["maxItems"] == 3
                    assert fields["answer"]["maximum"] == 2
                else:
                    assert "requested_choices" not in shown
                    assert "requested_tasks" not in shown
                    assert checklist["minItems"] == 1 and checklist["maxItems"] == 12
                    assert fields["choices"]["minItems"] == 2 and fields["choices"]["maxItems"] == 5
            minutes = 15 if extended else 5
            assert shown["local_study_minutes"] == minutes
            assert before <= shown["expires"] - minutes * 60 <= int(time.time())
            assert "checklist" in shown["study_roles"][-1] and "checklist" not in shown["study_roles"][0]
            assert shown["payload"]["instruction"] == goal and len(calls) == start
            n = len(body["context"]["sources"])
            assert [s["n"] for s in shown["payload"]["evidence"]["sources"]] == list(range(1, n + 1))
            assert all(set(row) == {"n", "text", "title"} for row in shown["payload"]["evidence"]["sources"])
            assert shown["payload"]["evidence"]["columns"] == [
                dict(source=35, column=col, title=name + "（选段）", count=2,
                     comparison=f"2 项，最小值为甲组（{lo}），最大值为乙组（{hi}）。")
                for col, name, lo, hi in [("B", "人数", "37", "61"), ("C", "均分", "85.5", "89")]]
            job = shown["request"]
            confirm = dict(request=job, allow_cloud=True)
            expect("agent-start", dict(confirm, study_pack=False), h, 409)
            expect("agent-start", confirm, h)
            end = time.monotonic() + 15
            while time.monotonic() < end:
                status = expect("agent-status", dict(book=book, request=job), h)
                if status["state"] not in ("queued", "running"):
                    break
                time.sleep(.05)
            assert status["state"] == state and status["study_pack"], status
            assert status["prompt"] == goal and status["expires"] == shown["expires"]
            assert status.get("structured", False) is structured
            assert server.formats[formats:] == ([("reviewer", shown["response_format"])] if structured else [])
            assert "endpoint" not in status and "approval" not in status
            assert len(calls) == start + 4 and calls[-1][1]["request"] == shown["payload"]
            assert "unsent" not in str(calls)
            assert all(uid not in str(calls[start:]) for uid in ids)
            return dict(op="study_pack", book=book, id=job)

        for bad in ["bad quote", "bad source", "bad quiz", "unescaped", "reject schema"]:
            rejected = generate(bad, "failed")
            expect("query", rejected, h, 409)
            expect("query", dict(op="get", id=rejected["id"]), h, 409)
        assert expect("query", dict(op="drafts", book=book), h) == []
        result = generate(body["prompt"])
        uid = result["id"]
        expect("query", result, CLIENT, 412)
        expect("query", dict(result, book=fresh()), h, 409)
        pack = expect("query", result, h)
        assert pack["model"] == "fixture" and pack["prompt"] == body["prompt"]
        assert pack["elapsed_seconds"] >= 0 and "structured" not in pack
        history = expect("agent-list", dict(book=book), h)
        assert next(r for r in history if r["id"] == uid)["prompt"] == body["prompt"][:80]
        assert "endpoint" not in pack and "api_key" not in pack
        assert not pack["local"] and pack["chart"]["items"][1]["number"] == "61"
        assert [p["source"] for p in pack["points"]] == [31, 33, 35, 37]
        chat = expect("query", dict(op="get", id=uid), h)
        assert chat["study_pack"] and "实验班 B2" not in str(chat)
        assert all(q["state"] == "pending" and "answer" not in q for q in pack["questions"])
        first, second = [q["id"] for q in pack["questions"]]
        run(409, op="submit", activity=first, reply=[1])
        run(op="review_activity", draft=first, approve=True)
        run(op="review_activity", draft=second, approve=False)
        assert not run(op="submit", activity=first, reply=[0])["correct"]
        assert run(op="submit", activity=first, reply=[1])["correct"]
        change = dict(op="set_study_checks", book=book, id=uid, revision=1, checked=[1])
        run(409, **dict(change, checked=[2]))
        assert run(**change)["revision"] == 2
        run(409, **change)
        pack = expect("query", result, h)
        assert pack["checked"] == [1] and pack["questions"][0]["last"]["picked"] == [1]
        assert pack["questions"][1]["state"] == "rejected"
        note = fresh()
        plan = dict(book=book, title="复习提纲", memo="本周计划", include_quote=False,
                    pack=dict(id=uid, revision=2, answers=True))
        preview = dict(op="reading_note_preview", request=note, plan=plan)
        proof = expect("query", preview, h)
        md = proof["markdown"]
        assert "实验班 B2 是 37" in md and "对照试验需要什么" not in md
        assert md.count("](#gewu-reading-") == 4 and "- [x] 核对" in md and "实验班" in md
        assert "| 乙组 | 61 |" in md and "](#gewu-study-" in md
        assert "取自本次研究资料" not in md and pack["summary"] == "取自本次研究资料。"
        assert "最小值为甲组（37）" in md and "最大值为乙组（61）" in md
        assert pack["chart"]["bounds"] == {"minimum": [0], "maximum": [1]}
        commit = dict(request=note, command=dict(op="save_reading_note", plan=plan,
                                                approval_digest=proof["approval_digest"]))
        changed = dict(plan, pack=dict(id=uid, revision=2, answers=False))
        assert "实验班 B2" not in expect("query", dict(preview, plan=changed), h)["markdown"]
        expect("run", dict(commit, command=dict(commit["command"], plan=changed)), h, 409)
        saved = expect("run", commit, h)
        assert saved["id"] == note and expect("run", commit, h) == saved
        links = dict(op="reading_note_links", note=note, book=book, rev=1)
        refs = expect("query", links, h)
        assert [r["id"] for r in refs] == ids and all(r["pack"] == uid for r in refs)
        for i, ref in enumerate(refs, 1):
            source = dict(op="reading_note_source", book=book, note=note, request=note, index=i)
            assert expect("query", source, h) == sources[pack["points"][i - 1]["source"] - 1]
        reopen = dict(op="reading_note_pack", book=book, note=note, request=note)
        # A corrected action may compare several points without inventing
        # check marks, new citations, or changes to the original study pack.
        before = len(calls)
        task_id = fresh()
        corrected_task = dict(item=2, task="对照实验组与 [考纲](#gewu-reading-forged)\n- [x] 核对", points=[1, 3])
        relinked = dict(item=1, task=pack["checklist"][0]["task"], points=[4])
        def task_query(rows):
            changes = dict(plan["pack"], task_revisions=rows)
            return dict(preview, request=task_id, plan=dict(plan, pack=changes))
        assert expect("query", dict(task_query([]), request=note), h) == proof
        for invalid in [
            [dict(corrected_task, item=0)], [dict(corrected_task, item=3)],
            [dict(corrected_task, points=[])], [dict(corrected_task, points=[0])],
            [dict(corrected_task, points=[5])], [dict(corrected_task, points=[1, 1])],
            [dict(corrected_task, points=[2, 1])], [dict(corrected_task, checked=True)],
            [dict(corrected_task, task=" \n")], [dict(corrected_task, task="字"*241)],
            [dict(corrected_task, task="a\x00b")], [dict(corrected_task, source=1)],
            [corrected_task, corrected_task], [corrected_task, relinked],
        ]:
            expect("query", task_query(invalid), h, 409)
        revised_tasks = task_query([relinked, corrected_task])
        task_proof = expect("query", revised_tasks, h)
        annotated = task_proof["markdown"]
        assert "- [ ] 复述抽样误差与样本量的关系 〔我的修订 · 要点 4〕" in annotated
        assert r"- [x] 对照实验组与 \[考纲\](\#gewu-reading-forged) - \[x\] 核对 〔我的修订 · 要点 1、3〕" in annotated
        assert annotated.count("](#gewu-reading-") == 4 and "实验班 B2 是 37" in annotated
        command = dict(op="save_reading_note", plan=revised_tasks["plan"], approval_digest=task_proof["approval_digest"])
        for alt in [[], [corrected_task], [relinked, dict(corrected_task, points=[1])],
                    [relinked, dict(corrected_task, task="另一个任务")]]:
            changed = dict(command, plan=task_query(alt)["plan"])
            expect("run", dict(request=task_id, command=changed), h, 409)
        task_commit = dict(request=task_id, command=command)
        assert expect("run", task_commit, h)["id"] == task_id
        task_links = expect("query", dict(links, note=task_id), h)
        assert [r["id"] for r in task_links] == ids and all(r["pack"] == uid for r in task_links)
        for index, point in enumerate(pack["points"], 1):
            saved_source = dict(source, note=task_id, request=task_id, index=index)
            assert expect("query", saved_source, h) == sources[point["source"] - 1]
        assert expect("query", result, h) == pack and len(calls) == before
        copy = fresh()
        apply(op="create", id=copy, book=book, title="copy", content=dict(kind="note", text=md))
        expect("query", dict(reopen, note=copy), h, 409)
        assert expect("query", dict(links, note=copy), h) == []
        append = fresh()
        plan["target"] = dict(id=note, rev=1)
        plan["pack"]["task_revisions"] = [relinked]
        shown = expect("query", dict(preview, request=append), h)
        assert "〔我的修订 · 要点 4〕" in shown["markdown"]
        change_plan = dict(commit["command"], plan=plan, approval_digest=shown["approval_digest"])
        assert expect("run", dict(request=append, command=change_plan), h)["rev"] == 2
        assert len(expect("query", dict(links, rev=2), h)) == 8
        # Keep useful source material even if a model refers to a nonexistent
        # choice. Only a reviewed explanation can reach a graded note.
        # The test service ignores the requested list length. Preserve its
        # actual tasks with a visible mismatch, even after reopening.
        flagged = generate(COUNTED)
        pending = expect("query", flagged, h)
        assert pending["structured"] is True
        assert pending["requested_tasks"] == 3 and len(pending["checklist"]) == 2
        draft, stale = [q["id"] for q in pending["questions"]]
        assert all(q["state"] == "pending" and "explanation" not in q for q in pending["questions"])
        queue = {row["draft"]: row for row in expect("snapshot", dict(book=book), h)["drafts"]}
        assert queue[draft]["unlisted_choices"] == ["D"] and "unlisted_choices" not in queue[stale]
        assert queue[stale]["requested_choices"] == 3 and "requested_choices" not in queue[draft]
        assert "prompt" not in queue[stale]
        original = queue[draft]["activity"]["explanation"]
        revision = "实验班 B2 是 37，另一个小组有 61 人。"
        corrected = dict(op="approve_revised_activity", draft=draft, explanation=revision)
        count = len(calls)
        for invalid in ("", "  ", original, "字"*901, "含\x00控制字符"):
            run(409, **dict(corrected, explanation=invalid))
        run(409, **dict(corrected, answer=0))
        run(409, op="submit", activity=draft, reply=[1])
        edit = dict(request=fresh(), command=corrected)
        assert expect("run", edit, h)["state"] == "approved"
        assert expect("run", edit, h)["state"] == "approved"
        run(409, **corrected)
        clean = expect("query", flagged, h)
        assert clean["questions"][0]["state"] == "ready" and revision not in str(clean)
        grade = run(op="submit", activity=draft, reply=[1])
        assert grade["correct"] and grade["explanation_edited"] and grade["explanation"] == revision
        assert grade["answer"] == [1] and original not in str(grade)
        edit_plan = dict(book=book, title="复核笔记", memo="", include_quote=False,
                         pack=dict(id=flagged["id"], revision=1, answers=True))
        edit_preview = dict(op="reading_note_preview", request=fresh(), plan=edit_plan)
        text = expect("query", edit_preview, h)["markdown"]
        assert "解析已手动修订" in text and revision in text and original not in text
        assert len(calls) == count
        omitted = expect("query", generate("bad data"), h)
        assert omitted["chart_omitted"] and not omitted["chart"] and len(omitted["points"]) == 4
        assert [m["column"] for m in omitted["metrics"] if not m["primary"]] == ["B", "C"]
        # Opening the local sheet is optional. The provider's rejected
        # chart must not reappear in the note, even after the user opts in.
        info = dict(id=omitted["id"], revision=1, answers=False)
        plain = dict(book=book, title="选段记录", memo="", include_quote=False, pack=info)
        view = dict(preview, request=fresh(), plan=plain)
        without_chart = expect("query", view, h)["markdown"]
        assert "| 甲组 |" not in without_chart and "模型图表未通过原文核对" in without_chart
        assert omitted["summary"] not in without_chart
        derived = expect("query", dict(view, plan=dict(plain, pack=dict(info, metric="B"))), h)
        assert "本地原表 · 人数" in derived["markdown"] and "| 甲组 | 37 |" in derived["markdown"]
        # Even an uncited source must remain immutable. The AI references
        # four files but the approved context also included a fifth note.
        extra = fresh()
        apply(op="create", id=extra, book=book, title="预习", content=dict(kind="note", text="对照原文"))
        body["context"]["sources"] = sources + [dict(id=extra, rev=1, part=0, quote="对照原文")]
        selected = expect("query", generate("sheet column"), h)
        assert selected["points"][0]["quote"] == sources[30]["quote"]
        assert [b["number"] for b in selected["chart"]["items"]] == ["37", "61"]
        assert selected["questions"][0]["prompt"] == "甲组人数是多少？"
        assert selected["questions"][0]["choices"] == ["61", "37", "98"]
        primary, alternate = selected["metrics"]
        assert primary == dict(column="B", chart=selected["chart"], primary=True)
        assert not alternate["primary"] and alternate["chart"]["items"][1]["number"] == "89"
        change = dict(id=selected["id"], revision=1, answers=False)
        comparison = dict(book=book, title="对照笔记", memo="", include_quote=False, pack=dict(change, metric="C"))
        extra_note = fresh()
        compare = dict(preview, request=extra_note, plan=comparison)
        match = expect("query", compare, h)
        assert "同表对照 · 均分" in match["markdown"] and "| 甲组 | 85.5 |" in match["markdown"]
        assert "| 乙组 | 61 |" in match["markdown"]
        assert "最小值为甲组（85.5）" in match["markdown"] and "我的补充" not in match["markdown"]
        assert alternate["chart"]["bounds"] == {"minimum": [0], "maximum": [1]}
        # Edits replace only prose in an explicitly confirmed note. Source
        # numbers, labels and data for metric replacements come from the host.
        original_query = dict(result, id=selected["id"])
        change_id = fresh()
        manual = dict(kind="personal", point=1, label="我的 [抽样]", detail="按班分层。\n[链接](#gewu-reading-forged)")
        calculated = dict(kind="metric", point=3, column="C")
        def request_revisions(revisions):
            edits = dict(comparison, pack=dict(change, revisions=revisions))
            return dict(compare, request=change_id, plan=edits)
        for invalid in [
            [dict(manual, point=0)], [dict(manual, point=5)], [manual, manual],
            [dict(manual, label="")], [dict(manual, label="x"*91)], [dict(manual, label="a\nb")],
            [dict(manual, detail=" \n")], [dict(manual, detail="x"*1001)],
            [dict(manual, source=0)], [dict(manual, source=len(selected["sources"])+1)],
            [dict(calculated, point=1)], [dict(calculated, column="E")], [calculated, manual],
            [dict(calculated, source=31)], [dict(calculated, number="999")],
            [dict(manual, url="file:///not-a-selected-document")], [dict(manual, column="B")],
        ]:
            expect("query", request_revisions(invalid), h, 409)
        last_source = len(selected["sources"])
        swapped = dict(manual, source=last_source)
        moved = expect("query", request_revisions([swapped, calculated]), h)
        assert f"〔我的修订 · 来源 {last_source}〕" in moved["markdown"] and "来源 31　" not in moved["markdown"]
        assert moved["markdown"].count("](#gewu-reading-") == 4
        edit_view = request_revisions([manual, calculated])
        edit_proof = expect("query", edit_view, h)
        corrected_text = edit_proof["markdown"]
        assert r"我的 \[抽样\]" in corrected_text and r"\[链接\](\#gewu-reading-forged)" in corrected_text
        assert "〔我的修订 · 来源 31〕" in corrected_text and "〔本机核算 · 来源 35〕" in corrected_text
        assert "均分（选段） · C 列" in corrected_text and "最大值为乙组（89）" in corrected_text
        assert "**组别**" not in corrected_text and "同表对照" not in corrected_text
        assert corrected_text.count("](#gewu-reading-") == 4 and "](#gewu-study-" in corrected_text
        write_edit = dict(op="save_reading_note", plan=edit_view["plan"], approval_digest=edit_proof["approval_digest"])
        for changed_rows in ([swapped, calculated], [dict(manual, label="变更"), calculated], [manual, dict(calculated, column="B")], []):
            modified_edit = dict(write_edit, plan=request_revisions(changed_rows)["plan"])
            expect("run", dict(request=change_id, command=modified_edit), h, 409)
        change_commit = dict(request=change_id, command=write_edit)
        assert expect("run", change_commit, h)["id"] == change_id
        assert expect("query", original_query, h) == selected
        assert len(expect("query", dict(links, note=change_id), h)) == 4
        # A personal correction can cite another approved source, without
        # falsely attributing it to an AI point or accepting arbitrary text.
        last = len(selected["sources"])
        def supplemental(nums):
            item = dict(comparison["pack"], supplement=nums)
            return dict(compare, plan=dict(comparison, pack=item))
        for invalid in ([0], [last+1], [last,last], [31], [1,2,3,4,5], ["x"]):
            expect("query", supplemental(invalid), h, 409)
        both = supplemental([last])
        check = expect("query", both, h)
        assert f"我的补充 · 来源 {last}　预习" in check["markdown"]
        assert check["approval_digest"] != match["approval_digest"]
        bad = dict(op="save_reading_note", plan=both["plan"], approval_digest=match["approval_digest"])
        expect("run", dict(request=extra_note, command=bad), h, 409)
        copy = fresh()
        proof_copy = expect("query", dict(both,request=copy),h)
        attach = dict(bad, approval_digest=proof_copy["approval_digest"])
        expect("run", dict(request=copy, command=attach),h)
        refs = expect("query",dict(links,note=copy),h)
        assert [r["id"] for r in refs] == [*ids,extra]
        cited = dict(op="reading_note_source",book=book,note=copy,request=copy,index=len(refs))
        assert expect("query",cited,h)==body["context"]["sources"][-1]
        for col in ("B", "D", "C2", "outside"):
            expect("query", dict(compare, plan=dict(comparison, pack=dict(change, metric=col))), h, 409)
        write_table = dict(op="save_reading_note", plan=comparison, approval_digest=match["approval_digest"])
        modified = dict(comparison, pack=change)
        expect("run", dict(request=extra_note, command=dict(write_table, plan=modified)), h, 409)
        assert expect("run", dict(request=extra_note, command=write_table), h)["id"] == extra_note
        snapshot = dict(plan, target=dict(id=extra, rev=1), pack=change)
        expect("query", dict(preview, request=fresh(), plan=snapshot), h, 409)
        count = len(calls)
        local = run(op="create_study_pack", book=book, sources=sources)
        offline = expect("query", dict(result, id=local["id"]), h)
        assert offline["local"] and offline["questions"] and len(calls) == count
        outside = dict(comparison, pack=dict(id=local["id"], revision=1, revisions=[manual]))
        expect("query", dict(preview, request=fresh(), plan=outside), h, 409)
        outside = dict(comparison, pack=dict(id=local["id"], revision=1, task_revisions=[
            dict(item=1, task="修改本地原句", points=[1])]))
        expect("query", dict(preview, request=fresh(), plan=outside), h, 409)
        assert sorted(m["chart"]["items"][0]["number"] for m in offline["metrics"]) == ["37", "85.5"]
    with workbench(binary, db, env) as session:
        h = credentials(session)
        assert expect("query", reopen, h)["id"] == uid
        assert expect("query", result, h) == pack
        assert expect("run", change_commit, h)["id"] == change_id
        assert expect("run", task_commit, h)["id"] == task_id
        assert expect("query", dict(reopen, note=task_id, request=task_id), h)["id"] == uid
        assert expect("query", original_query, h) == selected
        assert expect("query", dict(reopen, note=change_id, request=change_id), h)["id"] == selected["id"]
        reopened = expect("query", flagged, h)
        assert reopened["requested_tasks"] == 3 and reopened["checklist"] == pending["checklist"]
        last = reopened["questions"][0]["last"]
        assert last["explanation_edited"] and last["explanation"] == revision
        items = expect("snapshot", dict(book=book), h)["items"]
        assert next(d for d in items if d["id"] == uid)["study_pack"]
        apply(op="archive", id=ids[0], rev=1, archived=True)
        run(409, **dict(corrected, draft=stale))
        expect("query", result, h, 409)
        run(409, op="submit", activity=first, reply=[1])
        expect("query", dict(preview, request=fresh()), h, 409)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        verify(Path(sys.argv[1]).resolve(), Path(tmp))
    print("PASS: four real document formats, reviewed study packs, charts, quizzes, notes and restart")
