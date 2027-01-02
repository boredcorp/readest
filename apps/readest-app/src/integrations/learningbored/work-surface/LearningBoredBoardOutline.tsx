'use client';

import { ChevronDown } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import type { LearningBoredBoardOutlineItem, LearningBoredSourceSpan } from '../client';
import type { LearningBoredTranslationFunc } from '../presentation/context';
import { formatLearningBoredCopy } from '../presentation/context';
import { getLearningBoredSourceQuote } from '../source-span';

import styles from './LearningBoredWorkSurface.module.css';

export interface LearningBoredSourceInteractionProps {
  span?: LearningBoredSourceSpan;
  children: ReactNode;
  className?: string;
  passageText?: string;
  heading?: boolean;
  translate: LearningBoredTranslationFunc;
  onEnter?: (span: LearningBoredSourceSpan) => void;
  onLeave?: () => void;
}

export function LearningBoredSourceInteraction({
  span,
  children,
  className,
  passageText,
  heading,
  translate,
  onEnter,
  onLeave,
}: LearningBoredSourceInteractionProps) {
  const [expanded, setExpanded] = useState(false);
  const quoteId = useId();
  const quote = span && passageText ? getLearningBoredSourceQuote(passageText, span) : null;
  const trigger =
    span && quote !== null ? (
      <button
        type='button'
        className={`${styles['sourceButton']} ${className ?? ''}`}
        aria-controls={expanded ? quoteId : undefined}
        aria-expanded={expanded}
        aria-description={translate('Show or hide the exact words from your passage.')}
        data-interactive='true'
        data-source-start={span.sourceStart}
        data-source-end={span.sourceEnd}
        onClick={() => setExpanded((open) => !open)}
        onMouseEnter={() => onEnter?.(span)}
        onMouseLeave={onLeave}
        onFocus={() => onEnter?.(span)}
        onBlur={onLeave}
      >
        <span>{children}</span>
        <ChevronDown aria-hidden='true' />
      </button>
    ) : (
      <span className={className}>{children}</span>
    );

  return (
    <>
      {heading ? <h3 className={styles['boardTitle']}>{trigger}</h3> : trigger}
      {expanded && quote !== null ? (
        <blockquote
          className={styles['sourceQuote']}
          id={quoteId}
          aria-label={translate('From your passage')}
        >
          {quote}
        </blockquote>
      ) : null}
    </>
  );
}

export interface LearningBoredBoardOutlineProps {
  items: LearningBoredBoardOutlineItem[];
  passageText?: string;
  onSourceSpanEnter?: (span: LearningBoredSourceSpan) => void;
  onSourceSpanLeave?: () => void;
  translate?: LearningBoredTranslationFunc;
}

export default function LearningBoredBoardOutline({
  items,
  passageText,
  onSourceSpanEnter,
  onSourceSpanLeave,
  translate = formatLearningBoredCopy,
}: LearningBoredBoardOutlineProps) {
  return (
    <ol className={styles['outline']} aria-label={translate('Board text outline')}>
      {items.map((item) => (
        <li key={item.id} className={styles['outlineItem']} data-provenance={item.provenance}>
          <LearningBoredSourceInteraction
            span={item.provenance === 'anchored' ? item.sourceSpan : undefined}
            passageText={passageText}
            translate={translate}
            onEnter={onSourceSpanEnter}
            onLeave={onSourceSpanLeave}
            className={styles['outlineBody']}
          >
            <span className={styles['outlineLabel']}>{item.label}</span>
            {item.kind === 'relationship' || item.kind === 'group' ? (
              <span className={styles['outlineMeta']}>
                {translate(item.kind === 'relationship' ? 'Relationship' : 'Group')}
              </span>
            ) : null}
            {item.provenance === 'scaffold' ? (
              <span className={styles['scaffoldMarker']}>
                {translate('Added to help — not from your document')}
                {item.scaffoldForm ? ` · ${translate(item.scaffoldForm.replace('_', ' '))}` : ''}
              </span>
            ) : null}
            <span className={styles['outlineDescription']}>{item.description}</span>
            {item.caption ? (
              <span className={styles['outlineDetail']}>
                <strong>{translate('Figure caption:')}</strong> {item.caption}
              </span>
            ) : null}
            {item.analogyLimit ? (
              <span className={styles['outlineDetail']}>
                <strong>{translate('Where the analogy stops:')}</strong> {item.analogyLimit}
              </span>
            ) : null}
            {item.undefined ? (
              <span className={styles['outlineWarning']}>
                {translate('Named but not defined in the passage')}
              </span>
            ) : null}
            {item.figureFailed ? (
              <span className={styles['outlineDetail']}>
                {translate('Illustration unavailable. The structural explanation remains.')}
              </span>
            ) : null}
          </LearningBoredSourceInteraction>
          {item.labels && item.labels.length > 0 ? (
            <ol className={styles['labelList']} aria-label={translate('Figure labels')}>
              {item.labels.map((label, index) => (
                <li key={label.id}>
                  <LearningBoredSourceInteraction
                    span={
                      item.provenance === 'anchored' && label.provenance === 'anchored'
                        ? label.sourceSpan
                        : undefined
                    }
                    passageText={passageText}
                    translate={translate}
                    onEnter={onSourceSpanEnter}
                    onLeave={onSourceSpanLeave}
                  >
                    <strong>
                      {index + 1}. {label.text}:
                    </strong>{' '}
                    {label.description}
                  </LearningBoredSourceInteraction>
                </li>
              ))}
            </ol>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
