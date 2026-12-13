import type { LangId } from '../api/types';
import { flushNoteDrafts } from '../components/notes/useNoteDraft';
import { flushReadingPositions } from '../components/reader/readingPosition';

// Finish outstanding writes before taking a snapshot or replacing the library.
export async function prepareBackup(lang: LangId) {
  const [saved] = await Promise.all([flushNoteDrafts(), flushReadingPositions()]);
  if (!saved) {
    throw new Error(lang === 'zh'
      ? '有笔记尚未保存。请先处理未保存的草稿，再导出或恢复备份。'
      : 'Resolve pending note drafts before exporting or restoring a backup.');
  }
}
