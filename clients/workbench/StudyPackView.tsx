import { signal, Text, token, View } from "nsh";
import { Button, Checkbox, Tab, Tabs } from "nsh/base";
import { Icon } from "./Art";
import { CheckMark, Meter, rail, Tool, toolFocus } from "./ReaderControls";
import { DraftReview, SingleChoice, SubmitAnswer, choiceName } from "./StudyReview";
import { Evidence, StudyData, StudyMap, type EvidenceActions } from "./StudyVisuals";
import { api, run, type Draft, type StudyPack, type StudyQuestion } from "./sdk";
import { segmentedActiveStyle, segmentedTrackStyle, tabularNums, tokens as t, ui } from "./theme";

type Actions = EvidenceActions & {
  busy: boolean; drafts: Draft[]; pack: StudyPack;
  act: (action: () => Promise<void>) => void;
  update: (pack: StudyPack) => void; refresh: () => Promise<void>;
};
const small = () => ({...ui.caption,fontSize:12.5,lineHeight:19});

function TestCard(p: Actions & { question: StudyQuestion }) {
  const index = signal(-1), retry = signal(false), reveal = signal(false);
  const q = () => p.question;
  const item = () => p.pack.points[q().point-1];
  const draft = () => p.drafts.find((d) => d.draft===q().id);
  const result = () => retry() ? undefined : q().last;
  const selected = () => result()?.picked[0] ?? index();
  let request = crypto.randomUUID();
  async function reload() {
    p.update(await api.study.get(p.pack.book,p.pack.id));
    await p.refresh();
  }
  function review(approve: boolean) {
    p.act(async () => {
      await run({op:"review_activity",draft:q().id,approve});
      await reload();
    });
  }
  function submit() {
    if (index()<0 || result()) return;
    p.act(async () => {
      await run({op:"submit",activity:q().id,reply:[index()]},request);
      await reload();
      retry.set(false);
      request=crypto.randomUUID();
    });
  }
  const solution = () => {
    const answer = result()?.answer;
    return Array.isArray(answer) && typeof answer[0]==="number" ? choiceName(answer[0])+q().choices[answer[0]] : "";
  };
  return (
    <View style={{gap:12}}>
      <If when={q().state==="pending"}>
        <Text style={{...small(),color:t.creamText}}>AI 生成的题目需要先审核。加入学习活动后可以在这里直接作答。</Text>
        <If when={!!draft()} else={<Tool label="刷新待审核题目" onPress={() => p.act(reload)} disabled={p.busy} />}>
          <DraftReview draft={draft()!} busy={p.busy} review={review}/>
        </If>
      </If>
      <If when={q().state==="rejected"}><Text style={small()}>这道题已驳回，不计入练习，也不会保存到笔记。</Text></If>
      <If when={q().state==="ready"}>
        <Text role="header" style={{color:t.ink,fontSize:17,fontWeight:650,lineHeight:26}}>{q().prompt}</Text>
        <View style={{gap:10,borderWidth:1,borderColor:t.hairline,borderRadius:14,padding:12}}>
          <SingleChoice choices={q().choices} prefix="pack-choice-" prompt={q().prompt} value={selected()} result={result()}
            disabled={p.busy} change={(i) => index.set(i)} />
          <If when={!!result()} else={<SubmitAnswer submit={submit} disabled={p.busy || index()<0}/>}>
            <View style={{gap:8,padding:12,borderRadius:10,backgroundColor:result()?.correct?token("success-soft"):t.creamSoft}}>
              <Text style={{...ui.section,color:result()?.correct?t.emeraldText:t.creamText}}>
                {(result()?.correct?"回答正确":"再想一想")+"　"+solution()}
              </Text>
              <Text style={{color:t.ink,fontSize:14,lineHeight:22}}>{result()?.explanation}</Text>
            </View>
            <Tool label="再练一次" icon="rotate-ccw" disabled={p.busy} onPress={() => {
              retry.set(true); index.set(-1); reveal.set(false);
            }} />
          </If>
        </View>
      </If>
      <If when={q().state!=="rejected"}>
        <If when={!!result() || reveal()} else={
          <Tool icon="quote" kind="quiet" label="查看出题依据" onPress={() => reveal.set(true)} />
        }>
          <Evidence item={item()} name={p.name} locate={p.locate} />
        </If>
      </If>
    </View>
  );
}

function Tests(p: Actions) {
  const index=signal(0);
  const questions=() => p.pack.questions;
  const completed=() => questions().filter((q) => q.last).length;
  const correct=() => questions().filter((q) => q.last?.correct).length;
  return (
    <View style={{gap:13}}>
      <View style={{...rail,flexWrap:"wrap"}}>
        <Text style={{...ui.section,...tabularNums,flexGrow:1}}> {"单选　"+(index()+1)+" / "+questions().length} </Text>
        <Text style={{...small(),...tabularNums}}>{completed()?"已答 "+completed()+" 道 · 答对 "+correct()+" 道":"提交后查看解析"}</Text>
      </View>
      <View style={{...rail,gap:7,flexWrap:"wrap"}}>
        <Each of={questions()} key={(q) => q.id}>
          {(q,i) => (
            <Button selected={i()===index()} onPress={() => index.set(i())} disabled={p.busy}
              accessibilityLabel={"第 "+(i()+1)+" 题"} focusVisibleStyle={toolFocus()} hoverStyle={{backgroundColor:t.hover}}
              style={{...rail,gap:4,borderRadius:9,borderWidth:1,borderColor:t.hairline,paddingHorizontal:12,minHeight:34}}
              selectedStyle={{backgroundColor:t.mistBlueSoft,borderColor:t.mistBlue}}>
              <Text style={{...ui.section,...tabularNums,color:i()===index()?t.mistBlueText:t.secondary}}>{i()+1}</Text>
              <If when={!!q().last || q().state!=="ready"}>
                <Icon name={q().state==="pending"?"clock":q().last?.correct?"check":"x"} size={13}
                  color={q().last?.correct?t.emeraldText:t.secondary} />
              </If>
            </Button>
          )}
        </Each>
      </View>
      <Each of={[questions()[index()]]} key={(q) => q.id}>
        {(q) => <TestCard pack={p.pack} question={q()} busy={p.busy} act={p.act} drafts={p.drafts}
          update={p.update} refresh={p.refresh} name={p.name} locate={p.locate}/>}
      </Each>
      <If when={questions().length>1}>
        <View style={{...rail,justifyContent:"space-between"}}>
          <Tool label="上一题" icon="chevron-left" disabled={!index() || p.busy} onPress={() => index.set(index()-1)} />
          <Tool label="下一题" icon="chevron-right" kind="subtle" disabled={index()===questions().length-1 || p.busy}
            onPress={() => index.set(index()+1)} />
        </View>
      </If>
    </View>
  );
}

export function StudyPackView(p: Actions) {
  const tabs=[
    {id:"map",label:p.pack.layout==="steps"?"步骤":"图解",icon:"network"},
    ...(p.pack.chart ? [{id:"chart",label:"图表",icon:"chart-no-axes-column"}] : []),
    {id:"list",label:"清单",icon:"list-checks"},
    ...(p.pack.questions.length ? [{id:"quiz",label:"自测",icon:"graduation-cap"}] : []),
  ];
  const compact=signal(false), active=signal(p.pack.chart?"chart":"map"), index=signal(0);
  const checked=(i:number) => p.pack.checked.includes(i);
  const all=() => p.pack.checklist.length;
  const count=() => p.pack.checked.length;
  function check(i:number) {
    const pack=p.pack;
    const next=checked(i)?pack.checked.filter((n) => n!==i):[...pack.checked,i].sort((a,b) => a-b);
    p.act(async () => {
      const change=await api.study.check(pack,next);
      p.update({...pack,checked:change.checked,revision:change.revision});
    });
  }
  const pieces = new Set(p.pack.sources.map((s) => s.id)).size;
  const used = new Set([...p.pack.points,...(p.pack.chart?.items??[])].map((item) => p.pack.sources[item.source-1].id)).size;
  return (
    <View style={{gap:15}} onLayout={(e) => compact.set(e.bounds.size.width<370)}>
      <View style={{gap:8}}>
        <View style={{...rail,flexWrap:"wrap",gap:8}}>
          <Icon name={p.pack.local?"file-text":"sparkles"} size={16} color={t.lavenderText} />
          <Text style={{...small(),fontWeight:650,color:t.lavenderText}}>{p.pack.local?"本地摘录 · 未调用模型":"Agent 生成"}</Text>
          <Text style={{...small(),...tabularNums}}>{"引用 "+used+" / "+pieces+" 份资料"}</Text>
        </View>
        <Text role="header" style={{fontSize:23,fontWeight:700,lineHeight:32,color:t.ink}}>{p.pack.title}</Text>
        <View selectable><Text style={{color:t.ink,fontSize:15,lineHeight:24}}>{p.pack.summary}</Text></View>
      </View>
      <Tabs accessibilityLabel="学习包内容" style={segmentedTrackStyle()}>
        <Each of={tabs} key={(item) => item.id}>
          {(item) => (
            <Tab selected={active()===item().id} onPress={() => active.set(item().id)} accessibilityLabel={"学习包"+item().label}
              testID={"pack-"+item().id} hoverStyle={{backgroundColor:t.glassStrong}} focusVisibleStyle={toolFocus()}
              style={{...rail,flex:1,gap:5,paddingVertical:8,borderRadius:7,justifyContent:"center",
                ...(active()===item().id?segmentedActiveStyle():{})}}>
              <If when={!compact()}><Icon name={item().icon} size={15} color={active()===item().id?t.mistBlueText:t.secondary}/></If>
              <Text style={{fontSize:13.5,fontWeight:600,color:active()===item().id?t.ink:t.secondary}}>{item().label}</Text>
            </Tab>
          )}
        </Each>
      </Tabs>
      <If when={active()==="map"}>
        <StudyMap pack={p.pack} name={p.name} locate={p.locate} index={index()} choose={(i) => index.set(i)} />
      </If>
      <If when={active()==="chart" && !!p.pack.chart}>
        <StudyData chart={p.pack.chart!} name={p.name} locate={p.locate}/>
      </If>
      <If when={active()==="list"}>
        <View style={{gap:10}}>
          <View style={rail}>
            <Text style={{...ui.section,flex:1}}>行动清单</Text>
            <Text style={{...small(),...tabularNums}}>{count()+" / "+all()+" 已完成"}</Text>
          </View>
          <Meter label="清单进度" value={100*count()/all()} />
          <Each of={p.pack.checklist} key={(v) => v.task}>
            {(item,i) => (
              <View style={{ ...rail, gap:3, padding:6, borderWidth:1,borderColor:t.hairline,borderRadius:10,
                backgroundColor:checked(i())?token("success-soft"):t.paper }}>
                <Checkbox accessibilityLabel={item().task} testID={"pack-check-"+i()} checked={checked(i())} disabled={p.busy}
                  onChange={() => check(i())} style={{...rail,flex:1,padding:8,gap:11,minHeight:39,borderRadius:7}}
                  focusVisibleStyle={toolFocus()} hoverStyle={{backgroundColor:t.hover}}>
                  <CheckMark on={checked(i())}/>
                  <Text style={{flex:1,color:checked(i())?t.emeraldText:t.ink,fontSize:15,lineHeight:23}}>{item().task}</Text>
                </Checkbox>
                <Tool icon="network" name={"查看要点 "+item().point} tip={p.pack.points[item().point-1].label} onPress={() => {
                  index.set(item().point-1);active.set("map");
                }} />
              </View>
            )}
          </Each>
          <Text style={small()}>勾选后自动保存在本机。点右侧图标回到对应要点。</Text>
        </View>
      </If>
      <If when={active()==="quiz"}>
        <Tests pack={p.pack} busy={p.busy} drafts={p.drafts} act={p.act} update={p.update}
          refresh={p.refresh} name={p.name} locate={p.locate}/>
      </If>
      <If when={p.pack.chart_omitted || (!p.pack.local && !p.pack.chart && active()==="map")}>
        <Text style={{...small(),color:t.creamText}}>
          {p.pack.chart_omitted?"部分数值或类别未能匹配原文，已略过该图表。":"选文中没有形成可比较的数据系列。"}
        </Text>
      </If>
      <Text style={small()}>{p.pack.local ? (p.pack.questions.length?"本地练习只使用选段中的原句和数据。":"可区分的原句不足，未生成本地自测。")
        : "原文引句已匹配。解释、分类和答案请对照原文核实。"}</Text>
    </View>
  );
}
