import { useEffect, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';

interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

const SHORTCUT_GROUPS: { title: string; items: ShortcutItem[] }[] = [
  {
    title: 'Global Navigation',
    items: [
      { keys: ['Ctrl / ⌘', 'K'], description: 'Open Command Palette (search utilities)' },
      { keys: ['/'], description: 'Open Command Palette (when not typing)' },
      { keys: ['?'], description: 'Show / hide Keyboard Shortcuts' },
      { keys: ['Alt', 'H'], description: 'Return to Dashboard (All Utilities)' },
      { keys: ['Alt', 'T'], description: 'Toggle Light / Dark theme' },
      { keys: ['Alt', 'M'], description: 'Toggle Sidebar menu (mobile)' },
      { keys: ['Esc'], description: 'Close open modal, palette, or drawer' },
    ],
  },
  {
    title: 'Lists & Menus',
    items: [
      { keys: ['Tab', 'Shift + Tab'], description: 'Move between controls' },
      { keys: ['↑', '↓'], description: 'Navigate Command Palette & Sidebar items' },
      { keys: ['←', '→'], description: 'Navigate Dashboard category chips' },
      { keys: ['Enter', 'Space'], description: 'Activate button, tool, or file upload' },
    ],
  },
  {
    title: 'PDF Canvas Tools (Sign & Mask)',
    items: [
      { keys: ['↑', '↓', '←', '→'], description: 'Move selected signature or mask' },
      { keys: ['Shift', 'Arrow'], description: 'Resize mask (Mask PDF) / fast move (Sign PDF)' },
      { keys: ['+', '-'], description: 'Resize selected signature (Sign PDF)' },
      { keys: ['Delete', 'Backspace'], description: 'Remove selected signature or mask' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const timer = setTimeout(() => closeButtonRef.current?.focus(), 20);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-background/80 backdrop-blur-sm transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="keyboard-shortcuts-title"
        className="relative z-10 w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl border border-border bg-card shadow-2xl overflow-hidden animate-in fade-in-0 zoom-in-95 duration-150"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border/80">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-primary/10 text-primary">
              <Keyboard className="h-4 w-4" />
            </div>
            <div>
              <h2 id="keyboard-shortcuts-title" className="text-sm font-bold text-foreground">
                Keyboard Shortcuts
              </h2>
              <p className="text-xs text-muted-foreground">
                Navigate and operate Webtools without a mouse
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-5">
          {SHORTCUT_GROUPS.map(group => (
            <div key={group.title} className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {group.title}
              </h3>
              <div className="divide-y divide-border/50 rounded-xl border border-border/80 bg-background/50">
                {group.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-xs"
                  >
                    <span className="text-foreground/90">{item.description}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k, kIdx) => (
                        <kbd
                          key={kIdx}
                          className="inline-flex items-center px-1.5 py-0.5 rounded border border-border bg-muted font-mono text-[10px] font-semibold text-foreground shadow-sm"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="border-t border-border/80 px-5 py-3 bg-muted/30 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>Press <kbd className="px-1 py-0.5 rounded border border-border bg-card font-mono">?</kbd> anytime to toggle</span>
          <span>Press <kbd className="px-1 py-0.5 rounded border border-border bg-card font-mono">Esc</kbd> to close</span>
        </div>
      </div>
    </div>
  );
};
