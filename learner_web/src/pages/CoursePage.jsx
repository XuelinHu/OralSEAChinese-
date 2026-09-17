import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Layers } from 'lucide-react';
import { courseApi } from '../api.js';

export default function CoursePage() {
  const { courseId } = useParams();
  const [lessons, setLessons] = useState([]);
  const [status, setStatus] = useState('加载中…');

  useEffect(() => {
    let cancelled = false;
    courseApi
      .lessons(courseId)
      .then((data) => {
        if (cancelled) return;
        setLessons(data?.items || []);
        setStatus('');
      })
      .catch((error) => {
        if (!cancelled) setStatus(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  return (
    <div className="page">
      <header className="page-head">
        <Link to="/" className="icon-button" aria-label="返回">
          <ChevronLeft size={18} />
        </Link>
        <h1>课时</h1>
      </header>

      {status && <p className="status-line">{status}</p>}

      <div className="card-list">
        {lessons.map((lesson) => (
          <Link key={lesson.id} to={`/lesson/${lesson.id}`} className="card">
            <span className="card-icon">
              <Layers size={20} />
            </span>
            <span className="card-body">
              <strong>{lesson.title}</strong>
              {lesson.description && <small>{lesson.description}</small>}
            </span>
            <ChevronRight size={18} />
          </Link>
        ))}
      </div>

      {!status && lessons.length === 0 && <p className="muted">这个课程还没有课时。</p>}
    </div>
  );
}
