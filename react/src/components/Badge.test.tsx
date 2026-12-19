// SPDX-License-Identifier: MIT
import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

import { Badge } from './Badge';

const VARIANTS = ['default', 'primary', 'success', 'warning', 'danger', 'info'] as const;
const SIZES = ['sm', 'md', 'lg'] as const;

describe('Badge', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders children', () => {
    render(<Badge>New</Badge>);
    expect(screen.getByText('New')).toBeInTheDocument();
  });

  it.each(VARIANTS)('renders with "%s" variant', (variant) => {
    render(<Badge variant={variant}>{variant}</Badge>);
    expect(screen.getByText(variant)).toBeInTheDocument();
  });

  it.each(SIZES)('renders with "%s" size', (size) => {
    render(<Badge size={size}>{size}</Badge>);
    expect(screen.getByText(size)).toBeInTheDocument();
  });

  it('is not interactive by default', () => {
    render(<Badge data-testid="badge">static</Badge>);
    const badge = screen.getByTestId('badge');
    expect(badge).not.toHaveAttribute('role');
    expect(badge).not.toHaveAttribute('tabindex');
  });

  it('is interactive when onClick is provided', () => {
    const onClick = jest.fn();
    render(<Badge onClick={onClick}>clickable</Badge>);
    const badge = screen.getByRole('button');

    expect(badge).toHaveAttribute('tabindex', '0');
    fireEvent.click(badge);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('handles keyboard activation with Enter and Space', () => {
    const onClick = jest.fn();
    render(<Badge onClick={onClick}>keyboard</Badge>);
    const badge = screen.getByRole('button');

    fireEvent.keyDown(badge, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(1);

    const spaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    });
    badge.dispatchEvent(spaceEvent);
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('calls both onKeyDown and onClick for keyboard activation', () => {
    const onClick = jest.fn();
    const onKeyDown = jest.fn();
    render(
      <Badge onClick={onClick} onKeyDown={onKeyDown}>
        key
      </Badge>,
    );
    const badge = screen.getByRole('button');

    fireEvent.keyDown(badge, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('respects consumer preventDefault on keyDown without double-firing', () => {
    const onClick = jest.fn();
    const onKeyDown = jest.fn((e: React.KeyboardEvent<HTMLSpanElement>) => {
      e.preventDefault();
    });
    render(
      <Badge onClick={onClick} onKeyDown={onKeyDown}>
        guarded
      </Badge>,
    );
    const badge = screen.getByRole('button');

    fireEvent.keyDown(badge, { key: 'Enter' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('forwards standard span props and a ref', () => {
    const ref = React.createRef<HTMLSpanElement>();
    render(
      <Badge ref={ref} data-testid="badge" className="custom">
        forwarded
      </Badge>,
    );
    expect(ref.current).toBeInstanceOf(HTMLSpanElement);
    expect(screen.getByTestId('badge')).toHaveClass('custom');
  });

  it('allows overriding interactive props explicitly', () => {
    render(
      <Badge onClick={() => {}} role="tab" tabIndex={-1}>
        override
      </Badge>,
    );
    const badge = screen.getByRole('tab');
    expect(badge).toHaveAttribute('tabindex', '-1');
  });

  it('does not trigger onClick or preventDefault for non-activation keys', () => {
    const onClick = jest.fn();
    render(<Badge onClick={onClick}>key</Badge>);
    const badge = screen.getByRole('button');

    const escapeEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    badge.dispatchEvent(escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
  });
});