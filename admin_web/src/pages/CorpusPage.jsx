import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Plus, RefreshCw, Save, Trash2, Volume2 } from 'lucide-react';
import { assetUrl, corpusApi, courseApi, standardAudioApi } from '../api.js';
import StandardAudioPanel from '../components/StandardAudioPanel.jsx';

const emptyForm = {
  type: 'word',
  hanzi: '',
  pinyin: '',
  translationEn: '',
  difficulty: 1,
  tags: '',
  lessonId: '',
};

const emptyCourseForm = { title: '', description: '', levelCode: 'beginner', sortOrder: 1 };
const emptyLessonForm = { title: '', description: '', sortOrder: 1 };

function typeLabel(value) {
  return { all: '全部', pinyin: '拼音', word: '词语', sentence: '句子' }[value] || value;
}

export default function CorpusPage() {
  const [type, setType] = useState('all');
  const [items, setItems] = useState([]);
  const [courses, setCourses] = useState([]);
  const [lessons, setLessons] = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [courseForm, setCourseForm] = useState(emptyCourseForm);
  const [lessonForm, setLessonForm] = useState(emptyLessonForm);
  const [editingId, setEditingId] = useState(null);
  const [audioTarget, setAudioTarget] = useState(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('等待加载');

  const filteredCount = useMemo(() => items.length, [items]);

  async function loadLessons(courseId) {
    if (!courseId) {
      setLessons([]);
      return;
    }
    const data = await courseApi.lessons(courseId);
    setLessons(data?.items || []);
  }

  async function loadData(nextType = type) {
    setLoading(true);
    try {
      const [corpusData, courseData] = await Promise.all([
        corpusApi.list({ type: nextType }),
        courseApi.list(),
      ]);
      setItems(corpusData?.items || []);
      setCourses(courseData?.items || []);
      const courseId = selectedCourseId || courseData?.items?.[0]?.id || '';
      if (courseId) {
        setSelectedCourseId(courseId);
        await loadLessons(courseId);
      }
      setStatus(`已加载 ${corpusData?.items?.length || 0} 条语料`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData('all');
    // 首次进入加载一次即可，之后由各操作主动刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function startEdit(item) {
    setEditingId(item.id);
    setForm({
      type: item.type,
      hanzi: item.hanzi,
      pinyin: item.pinyin,
      translationEn: item.translationEn || '',
      difficulty: item.difficulty || 1,
      tags: (item.tags || []).join(', '),
      lessonId: item.lessonId || '',
    });
  }

  function resetForm() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function submitForm(event) {
    event.preventDefault();
    setLoading(true);
    try {
      const payload = { ...form, difficulty: Number(form.difficulty) };
      if (editingId) await corpusApi.update(editingId, payload);
      else await corpusApi.create(payload);
      resetForm();
      await loadData(type);
      setStatus(editingId ? '语料已更新' : '语料已新增');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function submitCourse(event) {
    event.preventDefault();
    setLoading(true);
    try {
      await courseApi.create({ ...courseForm, sortOrder: Number(courseForm.sortOrder), isPublished: true });
      setCourseForm(emptyCourseForm);
      await loadData(type);
      setStatus('课程已新增');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function submitLesson(event) {
    event.preventDefault();
    if (!selectedCourseId) {
      setStatus('请先选择课程');
      return;
    }
    setLoading(true);
    try {
      await courseApi.createLesson({
        ...lessonForm,
        courseId: selectedCourseId,
        sortOrder: Number(lessonForm.sortOrder),
      });
      setLessonForm(emptyLessonForm);
      await loadLessons(selectedCourseId);
      setStatus('课时已新增');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function deleteItem(item) {
    if (!window.confirm(`确认删除语料「${item.hanzi}」？`)) return;
    setLoading(true);
    try {
      await corpusApi.remove(item.id);
      await loadData(type);
      setStatus('语料已删除');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  function changeType(nextType) {
    setType(nextType);
    loadData(nextType);
  }

  async function deleteCourse(course) {
    if (!window.confirm(`确认删除课程「${course.title}」？该课程下的课时会一并删除，课时里的语料只解除归属。`)) return;
    setLoading(true);
    try {
      await courseApi.remove(course.id);
      if (selectedCourseId === course.id) {
        setSelectedCourseId('');
        setLessons([]);
      }
      await loadData(type);
      setStatus('课程已删除');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function deleteLesson(lesson) {
    if (!window.confirm(`确认删除课时「${lesson.title}」？课时下的语料只解除归属，不会被删除。`)) return;
    setLoading(true);
    try {
      await courseApi.removeLesson(lesson.id);
      await loadLessons(selectedCourseId);
      setStatus('课时已删除');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1>中文发音语料</h1>
          <p>管理拼音、词语和句子练习内容；给语料生成范读音频</p>
        </div>
        <button className="icon-button" onClick={() => loadData(type)} disabled={loading} title="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      <section className="toolbar">
        {['all', 'pinyin', 'word', 'sentence'].map((value) => (
          <button key={value} className={type === value ? 'seg-active' : ''} onClick={() => changeType(value)}>
            {typeLabel(value)}
          </button>
        ))}
        <span>{filteredCount} 条</span>
        <span className="toolbar-status">{status}</span>
      </section>

      <section className="content-grid">
        <section className="editor-panel">
          <div className="panel-title">
            <BookOpen size={18} />
            <h2>课程课时</h2>
          </div>
          <form className="inline-form" onSubmit={submitCourse}>
            <label>
              课程名称
              <input
                value={courseForm.title}
                onChange={(event) => setCourseForm({ ...courseForm, title: event.target.value })}
                required
              />
            </label>
            <label>
              说明
              <input
                value={courseForm.description}
                onChange={(event) => setCourseForm({ ...courseForm, description: event.target.value })}
              />
            </label>
            <button className="primary" type="submit" disabled={loading}>
              新增课程
            </button>
          </form>
          <label>
            当前课程
            <select
              value={selectedCourseId}
              onChange={async (event) => {
                setSelectedCourseId(event.target.value);
                await loadLessons(event.target.value);
              }}
            >
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.title}
                </option>
              ))}
            </select>
          </label>
          {selectedCourseId && (
            <button
              className="danger wide"
              type="button"
              disabled={loading}
              onClick={() => deleteCourse(courses.find((course) => course.id === selectedCourseId))}
            >
              <Trash2 size={15} />
              删除当前课程
            </button>
          )}
          <form className="inline-form" onSubmit={submitLesson}>
            <label>
              课时名称
              <input
                value={lessonForm.title}
                onChange={(event) => setLessonForm({ ...lessonForm, title: event.target.value })}
                required
              />
            </label>
            <label>
              说明
              <input
                value={lessonForm.description}
                onChange={(event) => setLessonForm({ ...lessonForm, description: event.target.value })}
              />
            </label>
            <button className="primary" type="submit" disabled={loading}>
              新增课时
            </button>
          </form>
          <div className="lesson-list">
            {lessons.map((lesson) => (
              <span key={lesson.id} className="lesson-chip">
                <button type="button" onClick={() => updateForm('lessonId', lesson.id)}>
                  {lesson.title}
                </button>
                <button
                  className="danger"
                  type="button"
                  title="删除课时"
                  disabled={loading}
                  onClick={() => deleteLesson(lesson)}
                >
                  <Trash2 size={14} />
                </button>
              </span>
            ))}
          </div>
        </section>

        <form className="editor-panel" onSubmit={submitForm}>
          <div className="panel-title">
            <Plus size={18} />
            <h2>{editingId ? '编辑语料' : '新增语料'}</h2>
          </div>
          <label>
            归属课时
            <select value={form.lessonId} onChange={(event) => updateForm('lessonId', event.target.value)}>
              <option value="">不指定</option>
              {lessons.map((lesson) => (
                <option key={lesson.id} value={lesson.id}>
                  {lesson.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            类型
            <select value={form.type} onChange={(event) => updateForm('type', event.target.value)}>
              <option value="pinyin">拼音</option>
              <option value="word">词语</option>
              <option value="sentence">句子</option>
            </select>
          </label>
          <label>
            汉字
            <input value={form.hanzi} onChange={(event) => updateForm('hanzi', event.target.value)} required />
          </label>
          <label>
            拼音
            <input value={form.pinyin} onChange={(event) => updateForm('pinyin', event.target.value)} required />
          </label>
          <label>
            英文释义
            <input value={form.translationEn} onChange={(event) => updateForm('translationEn', event.target.value)} />
          </label>
          <label>
            难度
            <input
              type="number"
              min="1"
              max="5"
              value={form.difficulty}
              onChange={(event) => updateForm('difficulty', event.target.value)}
            />
          </label>
          <label>
            标签
            <input value={form.tags} onChange={(event) => updateForm('tags', event.target.value)} />
          </label>
          <div className="form-actions">
            <button className="primary" type="submit" disabled={loading}>
              <Save size={16} />
              保存
            </button>
            <button type="button" onClick={resetForm}>
              清空
            </button>
          </div>
        </form>

        <section className="table-panel">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>类型</th>
                  <th>汉字</th>
                  <th>拼音</th>
                  <th>释义</th>
                  <th>难度</th>
                  <th>范读</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className={audioTarget?.id === item.id ? 'row-active' : ''}>
                    <td>
                      <span className={`type-pill type-${item.type}`}>{typeLabel(item.type)}</span>
                    </td>
                    <td>{item.hanzi}</td>
                    <td>{item.pinyin}</td>
                    <td>{item.translationEn}</td>
                    <td>{item.difficulty}</td>
                    <td>
                      {item.standardAudio?.storagePath ? (
                        <audio className="mini-audio" controls preload="none" src={assetUrl(item.standardAudio.storagePath)} />
                      ) : (
                        <span className="muted-cell">无</span>
                      )}
                    </td>
                    <td className="row-actions">
                      <button type="button" onClick={() => setAudioTarget(item)} title="标准音频">
                        <Volume2 size={15} />
                      </button>
                      <button type="button" onClick={() => startEdit(item)}>
                        编辑
                      </button>
                      <button className="danger" type="button" onClick={() => deleteItem(item)} title="删除">
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </section>

      {audioTarget && (
        <StandardAudioPanel
          corpusItem={audioTarget}
          onClose={() => setAudioTarget(null)}
          onChanged={() => loadData(type)}
        />
      )}
    </>
  );
}
