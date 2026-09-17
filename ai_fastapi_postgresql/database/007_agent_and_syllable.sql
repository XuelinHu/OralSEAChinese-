-- 音节级评测结果落库 + 语音陪练会话记录。

-- 发音评测返回的音节级分析（起止时间、期望/预测声调、置信度）此前只回给客户端，
-- 现在持久化，供后台音节时间轴标注和后续模型训练使用。
ALTER TABLE pronunciation_score
    ADD COLUMN IF NOT EXISTS syllable_analysis JSONB NOT NULL DEFAULT '[]'::JSONB;

CREATE TABLE IF NOT EXISTS agent_session (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    mode VARCHAR(16) NOT NULL CHECK (mode IN ('guided', 'free')),
    corpus_item_id UUID REFERENCES corpus_item(id) ON DELETE SET NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS agent_message (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id UUID NOT NULL REFERENCES agent_session(id) ON DELETE CASCADE,
    sender VARCHAR(16) NOT NULL CHECK (sender IN ('learner', 'teacher', 'system')),
    kind VARCHAR(32) NOT NULL DEFAULT 'text',
    content TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_session_user_id ON agent_session(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_message_session_id ON agent_message(session_id, created_at);
