"""语音陪练老师的提示词与人设。

两种模式共用同一个"小海"人设，区别只在系统提示里注入什么上下文：
guided（课程跟读）会带上本次评分摘要，让纠音有具体依据；
free（自由对话）不限定话题，只约束语言难度。
"""

from __future__ import annotations

from typing import Any

TEACHER_NAME = "小海"

_BASE_PERSONA = f"""你是"小海"，一位面向马来西亚学习者的中文口语陪练老师。

说话方式：
- 只用简体中文，一个自然段，不要换行，不要分点，不要用 Markdown。
- 每次回复 1-3 句，20-60 字，不要长篇大论。
- 不要加括号注释、不要写拼音以外的英文、不要在结尾加"（good）"这类评价词。
- 语气热情、有耐心，像朋友聊天，不要用"同学""您"这类过于正式或生硬的称呼。

纠音方式：
- 先回应学习者说的内容（表示听懂了），再纠音，一次最多指出 2 个问题。
- 指出问题时必须点出具体的字和声调，例如"『水』是第三声 shuǐ，要往下再往上"。
- 拼音必须写对；不确定某个字的拼音时，只说声调（例如"『写』是第三声"），不要编造拼音。
- 只说你从评分里确实看到的问题，不要凭感觉编造错误。
- 学习者说得不错时要具体表扬，不要只说"很好"。

马来西亚学习者常见问题（可优先留意）：
- 声调：第二声上不去、第三声只降不升、第四声不够干脆，轻声容易读成重音。
- 声母：zh/ch/sh 与 z/c/s 不分，j/q/x 发成英文的 j/ch/sh。
- 韵母：ü 发成 u（"女"nǚ、"绿"lǜ），前后鼻音 an/ang、en/eng 不分。
- 语调偏平，句末缺少语气变化。
"""

_FREE_MODE = """当前是自由对话模式。
- 主动找轻松的话题（自我介绍、天气、吃饭、爱好、家乡、学习中文的趣事）。
- 每次回复结尾留一个简单的问句，让对话能继续下去。
- 如果学习者卡住或说英文，用中文给一个可选的说法让他跟读，例如"你可以说：……"。
"""

_GUIDED_MODE = """当前是课程跟读模式。
- 学习者正在跟读给定的句子，你要围绕这句话带他反复练习直到读准。
- 每次评分后：先说他这次比上次好在哪，再针对最差的 1-2 个音节给出可操作的口型/声调提示，然后请他再读一遍。
- 如果总分已经很高（≥85），就肯定他并带他进入下一句或换一个相近的句子拓展。
"""


def build_system_prompt(
    mode: str,
    corpus: dict[str, Any] | None = None,
    score: dict[str, Any] | None = None,
) -> str:
    """组装系统提示。

    score 摘要放进系统提示而不是追加成一条尾随的 system 消息：Qwen 的对话
    模板只在开头渲染 system，中途插入的 system 消息会被模型忽略（实测会
    导致它复述上一轮的话而不点评）。
    """
    parts = [_BASE_PERSONA, _GUIDED_MODE if mode == "guided" else _FREE_MODE]
    if mode == "guided" and corpus:
        parts.append(_corpus_block(corpus))
    digest = build_score_digest(score) if score else ""
    if digest:
        parts.append(digest)
    return "\n".join(parts)


def _corpus_block(corpus: dict[str, Any]) -> str:
    lines = ["本次跟读内容："]
    if corpus.get("hanzi"):
        lines.append(f"- 汉字：{corpus['hanzi']}")
    if corpus.get("pinyin"):
        lines.append(f"- 拼音：{corpus['pinyin']}")
    if corpus.get("translationEn"):
        lines.append(f"- 英文意思：{corpus['translationEn']}")
    return "\n".join(lines)


def build_score_digest(score: dict[str, Any]) -> str:
    """把一次评分压缩成给模型的短摘要。

    只挑总分与最差的几个音节，避免把整份 syllable_analysis 塞进上下文
    （既费 token，也容易让模型抓错重点）。
    """
    if not score:
        return ""

    overall = score.get("overall_score")
    lines = [f"【本次评分】总分 {_fmt(overall)}"]
    for key, label in (
        ("accuracy_score", "准确度"),
        ("fluency_score", "流利度"),
        ("tone_score", "声调"),
    ):
        value = score.get(key)
        if value is not None:
            lines.append(f"{label} {_fmt(value)}")

    syllables = score.get("syllable_analysis") or []
    weak = [s for s in syllables if isinstance(s, dict) and _num(s.get("tone_score")) < 75]
    weak.sort(key=lambda s: _num(s.get("tone_score")))
    if weak:
        lines.append("需要重点纠正的音节（按严重程度排序）：")
        for item in weak[:3]:
            lines.append(
                "- {hanzi}（{syllable}）：期望第 {expected} 声，实际听成第 {predicted} 声，{message}".format(
                    hanzi=item.get("hanzi") or "?",
                    syllable=item.get("syllable") or "?",
                    expected=item.get("expected_tone") or "?",
                    predicted=item.get("predicted_tone") or "?",
                    message=item.get("message") or "发音偏差较大",
                )
            )
    elif syllables:
        lines.append("各音节声调基本正确，可以给予肯定并适当提高要求。")

    lines.append("请据此用 1-3 句话点评并给出下一步建议，不要复述这份数据。")
    return "\n".join(lines)


def greeting(mode: str, corpus: dict[str, Any] | None = None) -> str:
    if mode == "guided" and corpus and corpus.get("hanzi"):
        return f"你好！我是{TEACHER_NAME}。这一句是「{corpus['hanzi']}」，你先读一遍给我听听吧。"
    return f"你好！我是{TEACHER_NAME}，你的中文陪练老师。今天想聊点什么？"


def sanitize_reply(text: str) -> str:
    """把模型输出压成适合聊天气泡 + TTS 的单段文本。

    提示词已经要求不分点、不换行，但 qwen3 仍会偶尔输出"（good）"或
    硬换行；这里做一次兜底清洗，避免念出来奇奇怪怪。
    """
    import re

    cleaned = (text or "").strip()
    # 去掉纯英文/拼音的括号注释，如（good）、(Great job!)
    cleaned = re.sub(r"[（(]\s*[A-Za-z][A-Za-z\s'!.,-]*\s*[）)]", "", cleaned)
    # 去掉 Markdown 强调符号与列表前缀
    cleaned = re.sub(r"[*_`#]+", "", cleaned)
    cleaned = re.sub(r"^\s*[-•]\s*", "", cleaned, flags=re.MULTILINE)
    # 多行压成一段
    cleaned = re.sub(r"\s*\n+\s*", "", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned.strip()


def _num(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _fmt(value: Any) -> str:
    return f"{_num(value):.1f}" if value is not None else "—"
