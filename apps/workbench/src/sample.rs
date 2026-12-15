use super::*;
pub fn seed(e: &mut Engine) -> Result<()> {
    for (i, title) in ["高等数学", "线性代数", "概率论与数理统计"]
        .iter()
        .enumerate()
    {
        let book = Uuid::from_u128(100 + i as u128);
        let add = |e: &mut Engine, id, title: &str, content| {
            e.run(Request {
                request: Uuid::new_v4(),
                command: Command::Apply {
                    change: Change::Create {
                        id,
                        book,
                        title: title.into(),
                        content,
                    },
                },
            })
        };
        add(e, book, title, Content::Book)?;
        if i > 0 {
            continue;
        }
        let lessons = [
            (
                "函数与极限",
                "极限描述一个量无限接近某一数值的过程。\n\n例如，当 n 不断增大，1/n 越来越接近 0。这里我们关心的是变化的趋势，而不是它是否真正取到 0。\n\n函数在一点的极限存在，当且仅当左右极限存在且相等。\n\n下一节 [[导数与微分]]",
            ),
            (
                "导数与微分",
                "导数刻画函数在某一点的瞬时变化率，几何意义是曲线在该点的切线斜率。\n\n设 f(x) = x²。自变量由 x 变到 x + h，平均变化率等于 2x + h。当 h 趋近于 0，得到 f′(x) = 2x。\n\n在 x = 2 处，切线斜率为 4。试着画出这条切线。\n\n前置知识 [[函数与极限]]",
            ),
            (
                "微分中值定理",
                "拉格朗日中值定理将区间上的平均变化率和某个内点的瞬时变化率联系起来。\n\n条件为闭区间连续、开区间可导。",
            ),
            (
                "不定积分",
                "如果 F′(x) = f(x)，就称 F 是 f 的一个原函数。不定积分代表原函数的全体，别忘了常数 C。",
            ),
            (
                "定积分及其应用",
                "把区间细分成许多小段，计算每段上的近似面积并求和，取极限即可得到定积分。\n\n微积分基本定理建立了积分与求导之间的联系。",
            ),
            (
                "常微分方程",
                "最基本的微分方程描述未知函数与其导数的关系。例如 y′ = y 的通解是 y = C eˣ。",
            ),
        ];
        for (k, (name, text)) in lessons.iter().enumerate() {
            add(
                e,
                Uuid::from_u128(200 + k as u128),
                name,
                Content::Note {
                    text: text.to_string(),
                },
            )?;
        }
        for (j,(topic,prompt,exercise,why)) in [
            ("导数基础自测","函数 f(x) = x² 在 x = 2 处的导数是多少？",json!({"kind":"fill","accepted":["4","四"]}),"对 x² 求导得到 2x，代入 2，结果为 4。"),
            ("极限与连续","函数在一点的极限存在，需要满足什么条件？",json!({"kind":"flashcard","back":"左右极限都存在且相等。"}),"函数在该点的取值不影响极限。"),
            ("微积分核心概念","下面哪些操作互为逆运算？",json!({"kind":"multiple","choices":["求导与求原函数（相差常数）","加法与减法","求导与平方"],"answers":[0,1]}),"求导可以消去任意加法常数。")
        ].iter().enumerate(){
            e.run(serde_json::from_value(json!({"request":Uuid::from_u128(300+j as u128),"command":{"op":"create_activity","activity":{"topic":topic,"source":Uuid::from_u128(if j==1{200}else{201}),"rev":1,"prompt":prompt,"exercise":exercise,"explanation":why}}}))?)?;
        }
    }
    Ok(())
}
