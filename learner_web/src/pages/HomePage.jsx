import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BookOpen, ChevronRight, Mic, RefreshCw } from 'lucide-react';
import { courseApi, practiceApi } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { scoreTone } from '../components/ScoreCard.jsx';

export default function HomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [courses, setCourses] = useState([]);
  const [recent, setRecent] = useState([]);
  const [status, setStatus] = useState('加载中…');

  async function load() {
    setStatus('加载中…');
    try {
      const [courseData, historyData] = await Promise.all([
        courseApi.list(),
        practiceApi.history(5).catch(() => ({ items: [] })),
      ]);
      setCourses(courseData?.items || []);
      setRecent(historyData?.items || []);
      setStatus('');
    } catch (error) {
      setStatus(error.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="muted">你好，{user?.displayName || user?.username}</p>
          <h1>今天练哪一句？</h1>
        </div>
        <button className="icon-button" type="button" onClick={load} aria-label="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      <button className="agent-entry" type="button" onClick={() => navigate('/agent')}>
        <span className="agent-entry-icon">
          <Mic size={22} />
        </span>
        <span className="agent-entry-text">
          <strong>和 AI 老师小海对话</strong>
          <small>跟读纠音 / 自由聊天，两种模式</small>
        </span>
        <ChevronRight size={18} />
      </button>

      {status && <p className="status-line">{status}</p>}

      <section className="section">
        <h2>课程</h2>
        {courses.length === 0 && !status && <p className="muted">还没有课程，请让管理员先创建。</p>}
        <div className="card-list">
          {courses.map((course) => (
            <Link key={course.id} to={`/course/${course.id}`} className="card course-card">
              <span className="card-icon">
                <BookOpen size={20} />
              </span>
              <span className="card-body">
                <strong>{course.title}</strong>
                <small>
                  {course.levelCode || 'beginner'} · {course.lessonCount || 0} 课时
                </small>
                {course.description && <p>{course.description}</p>}
              </span>
              <ChevronRight size={18} />
            </Link>
          ))}
        </div>
      </section>

      {recent.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2>最近练习</h2>
            <Link to="/history" className="link">
              全部
            </Link>
          </div>
          <div className="card-list">
            {recent.map((item) => (
              <Link key={item.practiceRecordId} to={`/history/${item.practiceRecordId}`} className="card">
                <span className="card-body">
                  <strong>{item.corpusItem?.hanzi}</strong>
                  <small>{item.corpusItem?.pinyin}</small>
                </span>
                <span className={`score-pill ${scoreTone(item.score?.overallScore)}`}>
                  {Math.round(Number(item.score?.overallScore) || 0)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
