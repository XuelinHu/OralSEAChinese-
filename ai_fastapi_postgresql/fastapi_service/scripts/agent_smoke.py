#!/usr/bin/env python
"""语音陪练全链路冒烟测试。

模拟浏览器行为：登录拿 JWT → 连 /ws/agent → 发 init → 发一段
webm/opus 编码的"学习者录音" → 收 transcript/score/teacher_* → 结束会话。

用法：
    python scripts/agent_smoke.py --mode guided
    python scripts/agent_smoke.py --mode free --rounds 3
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import sys
from pathlib import Path

import httpx
import websockets

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.agent.tts import synthesize as tts_synthesize  # noqa: E402

NODE_URL = "http://127.0.0.1:8021"
WS_URL = "ws://127.0.0.1:8022/ws/agent"

GUIDED_CORPUS = {
    "id": None,
    "type": "sentence",
    "hanzi": "我想学习中文。",
    "pinyin": "wǒ xiǎng xué xí zhōng wén.",
    "translationEn": "I want to learn Chinese.",
}


def encode_webm(text: str) -> bytes:
    """合成语音 → webm/opus，模拟 Chrome MediaRecorder 的产物。"""
    import av
    import numpy as np

    from app.audio_io import decode_to_pcm

    wav, _engine, _rate, _hit = tts_synthesize(text)
    pcm, rate = decode_to_pcm(wav, 48000)

    samples = np.frombuffer(pcm, dtype=np.int16)
    buffer = io.BytesIO()
    with av.open(buffer, mode="w", format="webm") as container:
        stream = container.add_stream("libopus", rate=rate)
        stream.layout = "mono"
        frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = rate
        for packet in stream.encode(frame):
            container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)
    return buffer.getvalue()


async def pick_corpus(token: str) -> dict:
    """从真实语料库里挑一条句子，保证跟读记录能落进练习历史。"""
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.get(f"{NODE_URL}/api/v1/corpus")
        response.raise_for_status()
        items = response.json().get("items", [])
    sentences = [i for i in items if i.get("type") == "sentence"] or items
    if not sentences:
        raise RuntimeError("语料库为空，请先执行 npm run db:init")
    item = dict(sentences[0])
    print(f"使用语料：{item['hanzi']}（{item['pinyin']}）id={item['id']}")
    return item


async def login(username: str, password: str) -> tuple[str, dict]:
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.post(
            f"{NODE_URL}/api/v1/auth/login",
            json={"username": username, "password": password},
        )
        response.raise_for_status()
        data = response.json()
        return data["token"], data["user"]


async def _drain_greeting(ws) -> str:
    """读到问候语音为止，返回问候文本。"""
    text = ""
    while True:
        event = json.loads(await asyncio.wait_for(ws.recv(), timeout=120))
        if event["type"] == "teacher_text":
            text = event["text"]
        elif event["type"] == "teacher_audio":
            assert event.get("audio"), f"问候语音为空：{event.get('error')}"
            raw = base64.b64decode(event["audio"])
            assert raw[:4] == b"RIFF", "问候语音不是 WAV"
            print(f"  问候语音: {len(raw)}B wav @ {event['sampleRate']}Hz")
            return text


async def run_guided(token: str, corpus: dict, attempts: list[str]) -> dict:
    """跟读模式：读若干次，观察评分与纠音。"""
    summary: dict = {"events": [], "scores": [], "teacher": []}
    url = f"{WS_URL}?token={token}&mode=guided"

    async with websockets.connect(url, max_size=16 * 1024 * 1024) as ws:
        ready = json.loads(await ws.recv())
        assert ready["type"] == "ready", ready
        print(f"[ready] session={ready['sessionId']} mode={ready['mode']}")
        summary["sessionId"] = ready["sessionId"]

        await ws.send(json.dumps({"type": "init", "corpus": corpus}, ensure_ascii=False))
        greeting = await _drain_greeting(ws)
        print(f"[init ] {greeting!r}")

        for index, phrase in enumerate(attempts, 1):
            audio = encode_webm(phrase)
            print(f"\n--- 第 {index} 次跟读：合成音频说 {phrase!r}（{len(audio)}B webm）---")
            await ws.send(
                json.dumps(
                    {
                        "type": "audio_utterance",
                        "data": base64.b64encode(audio).decode("ascii"),
                        "mimeType": "audio/webm",
                    }
                )
            )

            score = None
            # 服务端出错后会回到 listening 等下一句，不会再发 teacher_audio；
            # 不跟踪这个状态就会一直等到 180s 超时，把"识别不可用"报成"超时"。
            round_error = None
            while True:
                event = json.loads(await asyncio.wait_for(ws.recv(), timeout=180))
                kind = event["type"]
                if kind == "status":
                    print(f"  status: {event['stage']}")
                    if event["stage"] == "listening" and round_error:
                        raise AssertionError(f"本轮被中断：{round_error}")
                elif kind == "transcript":
                    print(f"  识别: {event['text']!r} (backend={event['backend']})")
                    summary["events"].append(event)
                elif kind == "score":
                    score = event["score"]
                    summary["scores"].append(score)
                    syllables = score.get("syllable_analysis") or []
                    print(
                        f"  评分: 总分={score['overall_score']} 准确={score['accuracy_score']} "
                        f"流利={score['fluency_score']} 声调={score['tone_score']}"
                    )
                    for item in syllables:
                        print(
                            f"    {item.get('hanzi')} 期望第{item.get('expected_tone')}声 "
                            f"实际第{item.get('predicted_tone')}声 ({item.get('tone_score')})"
                        )
                elif kind == "teacher_text":
                    print(f"  老师: {event['text']}")
                    summary["teacher"].append(event["text"])
                elif kind == "teacher_audio":
                    assert event.get("audio"), f"老师语音为空：{event.get('error')}"
                    raw = base64.b64decode(event["audio"])
                    assert raw[:4] == b"RIFF", "老师语音不是 WAV"
                    print(f"  老师语音: {len(raw)}B wav, {event['sampleRate']}Hz")
                elif kind == "error":
                    print(f"  [!] {event['message']} (fatal={event.get('fatal')})")
                    summary["events"].append(event)
                    round_error = event["message"]
                    if event.get("fatal"):
                        break
                elif kind == "end":
                    break

                if kind == "teacher_audio":
                    break

            assert score is not None, "本轮没有收到评分"
            summary["scores"][-1] = score

        await ws.send(json.dumps({"type": "end_session"}))
        try:
            while True:
                event = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
                if event["type"] == "end":
                    break
        except (asyncio.TimeoutError, websockets.ConnectionClosed):
            pass

    return summary


async def run_free(token: str, rounds: int) -> dict:
    """自由对话模式：连续聊若干轮。"""
    summary: dict = {"teacher": [], "transcripts": []}
    url = f"{WS_URL}?token={token}&mode=free"
    openers = ["你好", "我喜欢吃马来西亚的椰浆饭", "今天天气很好"]

    async with websockets.connect(url, max_size=16 * 1024 * 1024) as ws:
        ready = json.loads(await ws.recv())
        assert ready["type"] == "ready", ready
        summary["sessionId"] = ready["sessionId"]
        print(f"[ready] session={ready['sessionId']}")
        print(f"[问候 ] {await _drain_greeting(ws)!r}")

        for index in range(rounds):
            phrase = openers[index % len(openers)]
            audio = encode_webm(phrase)
            print(f"\n--- 第 {index + 1} 轮：{phrase!r} ---")
            await ws.send(
                json.dumps(
                    {
                        "type": "audio_utterance",
                        "data": base64.b64encode(audio).decode("ascii"),
                        "mimeType": "audio/webm",
                    }
                )
            )

            reply = None
            round_error = None
            while True:
                event = json.loads(await asyncio.wait_for(ws.recv(), timeout=180))
                kind = event["type"]
                if kind == "status":
                    # 同 guided：出错后服务端回到 listening 不再回复，
                    # 不在这里跳出就会白等到超时。
                    if event["stage"] == "listening" and round_error:
                        raise AssertionError(f"本轮被中断：{round_error}")
                elif kind == "transcript":
                    print(f"  识别: {event['text']!r}")
                    summary["transcripts"].append(event["text"])
                elif kind == "teacher_audio":
                    raw = base64.b64decode(event["audio"])
                    print(f"  老师: {event['text']}  [{len(raw)}B wav]")
                    reply = event["text"]
                    summary["teacher"].append(reply)
                    break
                elif kind == "error":
                    print(f"  [!] {event['message']}")
                    round_error = event["message"]
                    if event.get("fatal"):
                        break
            assert reply, "本轮没有收到老师回复"

        await ws.send(json.dumps({"type": "end_session"}))

    return summary


async def check_bad_token() -> None:
    """无效 token 必须被拒（关闭码 4001）。"""
    url = f"{WS_URL}?token=not-a-real-token&mode=free"
    try:
        async with websockets.connect(url) as ws:
            # 服务端先发一条 fatal 的 error 帧，再以 4001 关闭，所以要把
            # 帧读干净才能等到 ConnectionClosed。
            while True:
                event = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
                assert event["type"] == "error", f"应先收到 error 帧，实际 {event}"
                assert event.get("fatal") is True, event
        raise AssertionError("无效 token 未被拒绝")
    except websockets.exceptions.ConnectionClosed as error:
        assert error.rcvd and error.rcvd.code == 4001, f"关闭码应为 4001，实际 {error.rcvd}"
        print(f"无效 token 正确被拒（code={error.rcvd.code} reason={error.rcvd.reason!r}）")


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["guided", "free", "both"], default="both")
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--username", default="demo_learner")
    parser.add_argument("--password", default="demo1234")
    parser.add_argument("--skip-bad-token", action="store_true")
    parser.add_argument(
        "--fake-corpus",
        action="store_true",
        help="用不存在的语料 id（不会落库），仅验证对话链路",
    )
    args = parser.parse_args()

    token, user = await login(args.username, args.password)
    print(f"登录成功：{user['username']} ({user['role']})")

    if not args.skip_bad_token:
        await check_bad_token()

    if args.mode in ("guided", "both"):
        print("\n========== 跟读模式 ==========")
        corpus = GUIDED_CORPUS if args.fake_corpus else await pick_corpus(token)
        # 第一次照着读，第二次故意读错一个音，看老师是否点出具体音节问题。
        summary = await run_guided(
            token, corpus, [corpus["hanzi"], "我想学写中文。"]
        )
        print(f"\n完成 {len(summary['scores'])} 轮，老师点评 {len(summary['teacher'])} 条")
        saved = [s.get("practice_record_id") for s in summary["scores"] if s.get("practice_record_id")]
        print(f"落库练习记录 {len(saved)} 条：{saved}")

    if args.mode in ("free", "both"):
        print("\n========== 自由对话模式 ==========")
        summary = await run_free(token, args.rounds)
        print(f"\n完成 {len(summary['teacher'])} 轮对话")

    print("\n全部通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
