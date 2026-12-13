# 中断后"回到原文"：认知科学与 HCI 证据

本项目的方法论依据。每条结论标注置信度：**硬**（可指导设计）/ **弱**（被夸大）/ **空白**（无直接证据）。

## 恢复代价

**Resumption lag** 有精确定义：打断结束后到第一个正确动作之间的时间。Altmann & Trafton（2004, CogSci, *Task Interruption: Resumption Lag and the Role of Cues*）测得 ≈ **3.8 秒**，是无打断时相邻动作间隔（1.9 秒）的两倍；**打断前一刻可见的线索能显著缩短它**（cue-availability effect）。机制见 Altmann & Trafton（2002, *Cognitive Science* 26:39–83）：目标带激活值，被打断后衰减并受干扰项抑制。Monk, Trafton & Boehm-Davis（2008, *JEP:Applied*）：打断越长、负荷越高，恢复越慢。

**Gloria Mark 的"打断代价"不是时间代价。** Mark, Gudith & Klocke（2008, CHI, *The cost of interrupted work: more speed and stress*）发现被频繁打断的人**反而更快**（20.3/20.6 分钟 vs 无打断 22.8 分钟，p<.05），错误率无差异；代价在主观负荷（压力 9.46 vs 6.92，p<.01）。广为流传的 **"23 分钟"** 出自 Mark, Gonzalez & Harris（2005, CHI）的**田野描述性统计**（57% 工作片段被打断），不是受控测量。Iqbal & Horvitz（2007, CHI, *Disruption and recovery of computing tasks*）：恢复阶段平均 16 分 33 秒（邮件）/ 11–12 分钟（IM），**27% 的挂起超过 2 小时**，被遮挡的应用恢复更慢（p<.005）——**可见性即提醒**。

**Attention residue**：Leroy（2009, *OBHDP* 109:168–181）用"未完成任务 + 无机会收尾"操纵测得后续任务受损。效应统计显著但量级温和，样本为商科学生，指标是间接行为探针。更有价值的是 Leroy & Glomb（2018, *Organization Science*）：**"ready-to-resume"（花几十秒写下回来要做什么）显著削弱残留效应**。

## Zeigarnik 与 Ovsiankina

Ghibellini & Meier（2025, *Humanities & Social Sciences Communications* 12:962, [doi](https://doi.org/10.1057/s41599-025-05000-w)）元分析：

- 剔除 Zeigarnik 原始研究后，中断/完成任务回忆比 = **0.99**；中断任务只占被回忆任务的 **49.16%**
- 可计算效应量研究合并 **d_z = 0.15**
- 效应只在"relaxed"（非评价性）情境出现，neutral 与 achievement 情境下**消失**
- **Ovsiankina（1928）反而更稳**：合并 21 项研究，加权恢复率 **67%**

**判决**：说"被打断的事更容易被记住"是弱/不可靠的；说"被打断的事有被回去做的倾向"是可复现的。产品叙事与指标必须围绕后者。

## 文本的位置记忆

Rothkopf（1971, *JVLVB* 10:608–613）：读者能高于机会水平地把句子归到页面四分之一，且与内容回忆正相关。

Lovelace & Southall（1983, *Memory & Cognition* 11:429–434, [pdf](https://link.springer.com/content/pdf/10.3758/BF03196979.pdf)）是这一支**唯一给出因果证据**的研究：

- 基线 P(L)≈.32–.33，P(R)≈.42–.52；P(L|R)=.43 vs P(L|¬R)=.24
- **实验 1（剥夺位置线索）**：连续纸卷阅读，内容回忆 .29 → .22（−25%，η²=.108，p<.05）
- **实验 2（恢复位置线索）**：题干放回原页面确切位置，正确填空 8.5 → 11.7 题（**+38%，η²=.223，p<.01**）

三个折扣：

1. 位置记忆**自动编码但低精度**，精度只到"页面四分之一"档（Hasher & Zacks 1979）
2. Cataldo & Oakhill（2000, *JEP:Educational Psychology* 92:791）：阅读好手与差手在纯空间记忆上**无差异**，差异在**顺序**表征——定位的主因可能是文本结构而非页面坐标
3. Jones & Dumais（1986）：纯"按位置归档"的检索随对象数量增加**迅速崩坏**——空间隐喻在少量稳定对象上有效，**规模上不成立**

媒介证据：Mangen, Olivier & Velay（2019, *Frontiers in Psychology* 10:38）——Kindle 与纸质在多数理解指标无差异，但 Kindle 读者在**定位故事事件位置**上更差。

## 前瞻记忆与"我读到哪了"

Dodhia & Dismukes（2008, *Applied Cognitive Psychology* 22:73–94）给出恢复失败的三个机制，**每条对应一个设计需求**：

1. 打断突然夺走注意，"回来要做什么"的意图未充分编码 → 需外部记录意图
2. 新任务需求减少识别恢复线索的机会 → 线索必须显眼，不需主动找
3. 打断到新任务的状态转换**缺少独特知觉标记** → **需要一个可感知的边界标记**

Trafton, Altmann, Brock & Mintz（2003, *IJHCS* 58:583–603）：打断前几秒的"前瞻编码/回溯复述"显著降低 resumption lag。Hodgetts & Jones（2006, *JEP:LMC* 32:1120）：**检索线索若在恢复时被改动，反而阻碍恢复**——这是"内容变了就别硬跳"的直接依据。

Teevan（2004, *How People Re-find Information When the Web Changes*）：人重找信息时"原来走过的路径"比时间线索更有用。

## 阅读中断的直接 HCI 工作

- Srivastava, Jain, Healey, Bylinskii & Dingler（2021, CHI EA, [doi](https://doi.org/10.1145/3411763.3451610)）：用户**偏好** "review"（前文摘要），但 "preview"（后文）对理解成绩作用更大——**偏好 ≠ 效果**
- Lill et al.（2026, TaCoS, [doi](https://doi.org/10.1145/3744916.3773226)）：32 名开发者，摘要给出最短恢复延迟，但**时间线的恢复成功率最高**——同样是偏好 ≠ 最优
- Foroughi, Werner, Barragán & Boehm-Davis（2015, *JEP:General* 144:704–709）：打断损害**跨段整合**类理解题；打断前给 **15 秒缓冲即可消除该损害**

## 证据分级

**硬**：resumption lag 与线索可用性；打断→主观压力上升而客观用时不一定上升；位置线索的因果作用（Lovelace & Southall）；打断前准备能降低成本；边界缺知觉标记；恢复以十分钟计且相当比例永不回来。

**弱/被夸大**：Zeigarnik（d_z=0.15，比值 0.99）；"23 分钟"（田野值当定律）；"attention residue"（真实但温和）；"空间记忆是阅读核心"（低精度，顺序表征可能才是主因）。

**空白**：电子阅读中阅读位置记忆随时间衰减的直接实证；"滚动偏移量作为检索线索"的直接实验——最接近的 Lovelace & Southall 用的是**静态分页印刷文本 + 四分之一页精度**，外推到连续滚动长网页是**合理但未被验证**的类推。

## 对设计的启示

1. **恢复位置必要但不充分**：位置是中等强度提取线索，但线索被改动时反而有害 → 页面变了宁可不恢复，或明确标注"页面已变化"。
2. **位置 + 前文片段叠成复合线索**：位置与内容互相启动（Lovelace & Southall 双向）、内容摘要类线索有效。
3. **标记要在中断那一刻生成，且视觉上单一可辨**，不能是回来时才生成的一行小字。
4. **让用户写一句"回来继续：___"**，比任何自动摘要更接近 Ovsiankina 机制（Leroy & Glomb 2018），成本极低且不依赖模型能力。
5. **论证用 Ovsiankina 与恢复成本，不用 Zeigarnik**；成功指标定在**再定向时间与主观负荷**，不是"总阅读时长"（Mark 2008 表明被打断的人可能读得更快）。
