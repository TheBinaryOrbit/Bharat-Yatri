import { useRef } from 'react';
import { Paperclip, X } from 'lucide-react';
import { Button } from '../ui/index.js';

export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp';
export const DOC_ACCEPT = `${IMAGE_ACCEPT},application/pdf`;
const MAX_BYTES = 5 * 1024 * 1024;

// A file chooser that shows what was picked. `multiple` hands back an array. Files over the
// server's 5 MB cap are refused here rather than after a slow upload.
export function FilePick({ file, onChange, accept = IMAGE_ACCEPT, multiple = false, label = 'Choose file', max = 3 }) {
  const ref = useRef(null);
  const files = multiple ? file || [] : file ? [file] : [];

  const pick = (e) => {
    const chosen = Array.from(e.target.files || []).filter((f) => {
      if (f.size <= MAX_BYTES) return true;
      window.alert(`${f.name} is over 5 MB. Choose a smaller file.`);
      return false;
    });
    e.target.value = '';
    if (!chosen.length) return;
    onChange(multiple ? chosen.slice(0, max) : chosen[0]);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={ref} type="file" accept={accept} multiple={multiple} className="hidden" onChange={pick} />
      <Button variant="secondary" size="sm" onClick={() => ref.current?.click()}>
        <Paperclip size={13} /> {files.length ? 'Change' : label}
      </Button>
      {files.length > 0 && (
        <>
          <span className="min-w-0 truncate text-xs text-ink/60">{files.map((f) => f.name).join(', ')}</span>
          <Button variant="ghost" size="icon" onClick={() => onChange(multiple ? [] : null)} aria-label="Clear file">
            <X size={13} />
          </Button>
        </>
      )}
    </div>
  );
}
