-- 008: 同一条语料的同一个标准音频文件只保留一行。
--
-- 背景：范读按文本内容哈希命名（uploads/standard/<sha256>.wav），所以在磁盘上
-- 天然去重；但 audio_asset 每次 POST 都 INSERT，重复点"生成范读"会在库里堆出
-- 多行指向同一个文件。这里加一条部分唯一索引，让写入走 ON CONFLICT 幂等。
--
-- 只约束 audio_type='standard'：学习者录音（learner）每次练习都写新文件，
-- 不需要这个约束。索引建在 (corpus_item_id, storage_path) 上而不是只按
-- storage_path：同一段文字被两条语料共用时，各自都该有一行记录可查。

-- 建索引前先清掉历史重复行（保留最早的一条）。没有这一步，在已经跑过的库上
-- 建唯一索引会直接失败。标准音频不被任何表外键引用，删重复行是安全的。
DELETE FROM audio_asset a
USING audio_asset b
WHERE a.audio_type = 'standard'
  AND b.audio_type = 'standard'
  AND a.corpus_item_id = b.corpus_item_id
  AND a.storage_path = b.storage_path
  AND (a.created_at, a.id) > (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_audio_asset_standard_file
  ON audio_asset (corpus_item_id, storage_path)
  WHERE audio_type = 'standard';
