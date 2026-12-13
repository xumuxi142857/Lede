import { lazy, Suspense, type ComponentProps } from 'react';
import { useI18n } from '../../i18n';
import type { RichNoteEditor } from './RichNoteEditor';

export type { NoteTemplateItem, NoteQuickAction } from './RichNoteEditor';
type Props = ComponentProps<typeof RichNoteEditor>;

// Keep the editor toolkit out of the initial library and reading bundles.
// Draft ownership stays with the mounted pane while the editor is loading.
const Editor = lazy(async () => {
  try {
    return { default: (await import('./RichNoteEditor')).RichNoteEditor };
  } catch {
    return { default: NotePreview };
  }
});

function NotePreview({ draft, footerRight }: Props) {
  const zh = useI18n().lang === 'zh';
  return (
    <div className="lede-scroll overflow-auto text-[13px]">
      <p role="alert" className="mb-2 text-[var(--warn)]">
        {zh ? '编辑器加载失败，当前只读。请重新打开 Lede 后再编辑。' : 'Editor unavailable. Reopen Lede to edit this note.'}
      </p>
      <div className="whitespace-pre-wrap break-words">{draft.value}</div>
      {footerRight}
    </div>
  );
}

export function NoteEditor(props: Props) {
  const zh = useI18n().lang === 'zh';
  return (
    <Suspense fallback={<div role="status" className="p-3 text-[13px] text-[var(--ink-muted)]">
      {zh ? '正在打开笔记…' : 'Opening note…'}
    </div>}>
      <Editor {...props} />
    </Suspense>
  );
}
