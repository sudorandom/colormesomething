import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface GallerySelectOption<T extends string> {
  value: T;
  label: string;
  icon: React.ReactNode;
  title?: string;
}

export interface GallerySelectMenuProps<T extends string> {
  value: T;
  options: readonly GallerySelectOption<T>[];
  ariaLabel: string;
  onChange: (value: T) => void;
  align?: 'left' | 'right';
  className?: string;
}

/**
 * Compact frosted dropdown pill selector for Gallery toolbars (sort order & layout view).
 * Replaces multi-button segmented strips with a single quiet pill and an accessible menu popover.
 */
export function GallerySelectMenu<T extends string>({
  value,
  options,
  ariaLabel,
  onChange,
  align = 'right',
  className,
}: GallerySelectMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const activeOption = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const focusOptionAt = (idx: number) => {
    const count = options.length;
    if (count === 0) return;
    const wrapped = ((idx % count) + count) % count;
    itemRefs.current[wrapped]?.focus();
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        const startIdx = Math.max(
          0,
          options.findIndex((opt) => opt.value === value),
        );
        requestAnimationFrame(() => focusOptionAt(startIdx));
      } else {
        focusOptionAt(0);
      }
    }
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIdx = itemRefs.current.findIndex((el) => el === document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusOptionAt(currentIdx < 0 ? 0 : currentIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusOptionAt(currentIdx < 0 ? options.length - 1 : currentIdx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusOptionAt(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusOptionAt(options.length - 1);
    }
  };

  if (!activeOption) return null;

  return (
    <div
      ref={rootRef}
      className={`gallery-select-menu${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
    >
      <button
        ref={triggerRef}
        type="button"
        className="gallery-menu-trigger"
        aria-label={`${ariaLabel}: ${activeOption.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={activeOption.title ?? activeOption.label}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="gallery-menu-trigger-icon" aria-hidden="true">
          {activeOption.icon}
        </span>
        <span className="gallery-menu-trigger-label">{activeOption.label}</span>
        <ChevronDown size={13} className="gallery-menu-caret" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={menuId}
          className={`gallery-menu-popover gallery-menu-popover--${align}`}
          role="menu"
          aria-label={ariaLabel}
          onKeyDown={handleMenuKeyDown}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={isSelected}
                title={opt.title ?? opt.label}
                className={`gallery-menu-item${isSelected ? ' is-selected' : ''}`}
                onClick={() => {
                  setOpen(false);
                  onChange(opt.value);
                }}
              >
                <span className="gallery-menu-item-icon" aria-hidden="true">
                  {opt.icon}
                </span>
                <span className="gallery-menu-item-label">{opt.label}</span>
                <span className="gallery-menu-item-check" aria-hidden="true">
                  {isSelected && <Check size={14} strokeWidth={2.4} />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
