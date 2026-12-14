/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useEffect, useRef, useState } from 'react';

export interface MultiSelectOption {
	value: string;
	label: string;
}

interface MultiSelectDropdownProps {
	label: string;
	options: MultiSelectOption[];
	selected: string[];
	onChange: (next: string[]) => void;
}

export function MultiSelectDropdown({
	label,
	options,
	selected,
	onChange,
}: Readonly<MultiSelectDropdownProps>) {
	const [open, setOpen] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) {
			return;
		}
		const handleOutside = (e: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
				setOpen(false);
			}
		};
		document.addEventListener('mousedown', handleOutside);
		return () => document.removeEventListener('mousedown', handleOutside);
	}, [open]);

	const toggleValue = (value: string) => {
		if (selected.includes(value)) {
			onChange(selected.filter(v => v !== value));
		} else {
			onChange([...selected, value]);
		}
	};

	let buttonText = label;
	if (selected.length === 1) {
		const found = options.find(o => o.value === selected[0]);
		buttonText = `${label}: ${found?.label ?? selected[0]}`;
	} else if (selected.length > 1) {
		buttonText = `${label} (${selected.length})`;
	}

	return (
		<div className="multiselect" ref={containerRef}>
			<button
				type="button"
				className={`multiselect-trigger${selected.length > 0 ? ' has-selection' : ''}`}
				aria-expanded={open}
				aria-haspopup="listbox"
				onClick={() => setOpen(prev => !prev)}
			>
				<span>{buttonText}</span>
				<span className="multiselect-caret" aria-hidden="true">
					▾
				</span>
			</button>
			{open ? (
				<div className="multiselect-menu" role="listbox" aria-multiselectable="true" aria-label={label}>
					{selected.length > 0 ? (
						<button
							type="button"
							className="multiselect-clear"
							onClick={() => onChange([])}
						>
							Clear {label.toLowerCase()}
						</button>
					) : null}
					{options.length === 0 ? (
						<div className="multiselect-empty">No options</div>
					) : (
						options.map(option => {
							const checked = selected.includes(option.value);
							return (
								<label key={option.value} className="multiselect-option">
									<input
										type="checkbox"
										checked={checked}
										onChange={() => toggleValue(option.value)}
									/>
									<span>{option.label}</span>
								</label>
							);
						})
					)}
				</div>
			) : null}
		</div>
	);
}
