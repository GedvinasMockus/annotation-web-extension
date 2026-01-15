console.log("Content script loaded");

chrome.runtime.onMessage.addListener(async message => {
	if (message.action === "captureSelection") {
		captureSelection();
	}
	if (message.action === "createHighlight") {
		createHighlight(message.text, message.pageUrl, message.position, message.fragmentUrl);
	}
	if (message.action === "showToast") {
		showToast(message.message, !message.success);
	}
});


// Capture current selection, generate a best-effort Scroll-to-Text Fragment URL,
// then ask background to forward "createHighlight" back to this tab.
function captureSelection() {
	const selection = window.getSelection();
	if (!selection || !selection.rangeCount) return;

	const range = selection.getRangeAt(0);
	const selectedText = selection.toString().trim();
	if (!selectedText) return;

	// Clone BEFORE we mutate DOM with a <span>.
	const originalRange = range.cloneRange();

	// Expand to word boundaries for better Text Fragment matching.
	const snappedRange = snapRangeToWordBoundaries(originalRange);
	const snappedText = snappedRange.toString().replace(/\s+/g, " ").trim();

	const fragmentUrl = buildTextFragmentUrl(location.href, snappedText);

	const rect = range.getBoundingClientRect();
	chrome.runtime.sendMessage({
		action: "createHighlight",
		text: selectedText, // keep exact user selection (can be mid-word)
		fragmentUrl,
		position: { x: rect.left + window.scrollX, y: rect.bottom + window.scrollY },
		pageUrl: location.href
	});
}

// Build URL with #:~:text=. Note: text fragments match best on word boundaries.
function buildTextFragmentUrl(pageUrl, range, selectedText) {
	const normalize = (s) => (s || "").replace(/\s+/g, " ").trim();
	const enc = (s) => encodeURIComponent(s);

	const text = normalize(selectedText);
	if (!text) return pageUrl.split("#")[0];

	// Grab context around the range even if it spans multiple nodes
	const { prefix, suffix } = getTextContextAroundRange(range, 40);

	// Optional: trim prefix/suffix so they start/end at word boundaries (helps matching)
	const safePrefix = trimPrefixToWordBoundary(prefix);
	const safeSuffix = trimSuffixToWordBoundary(suffix);

	let directive = "";
	if (safePrefix && safeSuffix) {
		directive = `#:~:text=${enc(safePrefix)}-,${enc(text)},-${enc(safeSuffix)}`;
	} else {
		directive = `#:~:text=${enc(text)}`;
	}

	const base = pageUrl.split("#")[0];
	return base + directive;
}

function getTextContextAroundRange(range, contextChars = 40) {
	// Collect up to contextChars characters before start and after end across text nodes.
	const prefix = collectTextBefore(range, contextChars);
	const suffix = collectTextAfter(range, contextChars);
	return { prefix, suffix };
}

function collectTextBefore(range, maxChars) {
	const { startContainer, startOffset } = range;

	// 1) Take from the startContainer itself if it's a text node
	let out = "";
	if (startContainer.nodeType === Node.TEXT_NODE) {
		out = (startContainer.textContent || "").slice(0, startOffset);
	}

	// 2) Then walk previous text nodes in document order
	const prevNodes = getPreviousTextNodes(startContainer);
	for (const n of prevNodes) {
		if (out.length >= maxChars) break;
		out = (n.textContent || "") + out;
	}

	// Keep only the last maxChars
	out = out.slice(Math.max(0, out.length - maxChars));
	return out.replace(/\s+/g, " ").trim();
}

function collectTextAfter(range, maxChars) {
	const { endContainer, endOffset } = range;

	// 1) Take from the endContainer itself if it's a text node
	let out = "";
	if (endContainer.nodeType === Node.TEXT_NODE) {
		out = (endContainer.textContent || "").slice(endOffset);
	}

	// 2) Then walk next text nodes in document order
	const nextNodes = getNextTextNodes(endContainer);
	for (const n of nextNodes) {
		if (out.length >= maxChars) break;
		out = out + (n.textContent || "");
	}

	// Keep only the first maxChars
	out = out.slice(0, maxChars);
	return out.replace(/\s+/g, " ").trim();
}

function getPreviousTextNodes(node) {
	// Returns previous text nodes in reverse document order (closest first)
	const all = getAllTextNodes(document.body || document.documentElement);
	const idx = all.indexOf(getNearestTextNode(node, /*preferPrev*/ true));
	if (idx <= 0) return [];
	return all.slice(0, idx).reverse();
}

function getNextTextNodes(node) {
	// Returns next text nodes in document order (closest first)
	const all = getAllTextNodes(document.body || document.documentElement);
	const idx = all.indexOf(getNearestTextNode(node, /*preferPrev*/ false));
	if (idx < 0 || idx >= all.length - 1) return [];
	return all.slice(idx + 1);
}

function getNearestTextNode(node, preferPrev) {
	// If node is a text node, return it.
	if (node && node.nodeType === Node.TEXT_NODE) return node;

	// If it's an element (or other), pick the nearest text node inside it;
	// fallback to neighbor direction based on preferPrev.
	if (node && node.nodeType === Node.ELEMENT_NODE) {
		const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
		if (!preferPrev) {
			const first = w.nextNode();
			if (first) return first;
		} else {
			let last = null;
			while (w.nextNode()) last = w.currentNode;
			if (last) return last;
		}
	}

	// If we still don't have a text node, just return the node (will fail indexOf),
	// but we’ll be safe (prefix/suffix will end up empty).
	return node;
}

function getAllTextNodes(root) {
	const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
	const nodes = [];
	while (w.nextNode()) nodes.push(w.currentNode);
	return nodes;
}

// Word-boundary helpers (ASCII-ish; tweak if you need Lithuanian/Unicode behavior)
function trimPrefixToWordBoundary(prefix) {
	const s = prefix.replace(/\s+/g, " ").trim();
	if (!s) return "";
	// Keep from the last whitespace onward (so it starts at a word boundary)
	const i = s.lastIndexOf(" ");
	return i === -1 ? s : s.slice(i + 1);
}

function trimSuffixToWordBoundary(suffix) {
	const s = suffix.replace(/\s+/g, " ").trim();
	if (!s) return "";
	// Keep up to first whitespace (so it ends at a word boundary)
	const i = s.indexOf(" ");
	return i === -1 ? s : s.slice(0, i);
}

// Best-effort: expand the start and end of a range to word boundaries even if it spans nodes.
function snapRangeToWordBoundaries(range) {
	const snapped = range.cloneRange();
	const start = coerceToTextPosition(snapped.startContainer, snapped.startOffset, "start");
	const end = coerceToTextPosition(snapped.endContainer, snapped.endOffset, "end");
	if (!start || !end) return range;

	snapped.setStart(start.node, start.offset);
	snapped.setEnd(end.node, end.offset);

	expandStartToWordBoundary(snapped);
	expandEndToWordBoundary(snapped);
	return snapped;
}

function coerceToTextPosition(container, offset, which) {
	if (container.nodeType === Node.TEXT_NODE) return { node: container, offset };

	if (container.nodeType !== Node.ELEMENT_NODE) return null;

	const root = container;

	if (which === "start") {
		const child = root.childNodes[offset] || null;
		const node = firstTextNode(child) || nextTextNodeFrom(root, child);
		return node ? { node, offset: 0 } : null;
	} else {
		const child = root.childNodes[Math.max(0, offset - 1)] || null;
		const node = lastTextNode(child) || prevTextNodeFrom(root, root.childNodes[offset] || null);
		return node ? { node, offset: (node.textContent || "").length } : null;
	}

	function firstTextNode(node) {
		if (!node) return null;
		if (node.nodeType === Node.TEXT_NODE) return node;
		const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
		return w.nextNode();
	}
	function lastTextNode(node) {
		if (!node) return null;
		if (node.nodeType === Node.TEXT_NODE) return node;
		const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
		let last = null;
		while (w.nextNode()) last = w.currentNode;
		return last;
	}
	function nextTextNodeFrom(parent, fromChild) {
		const w = document.createTreeWalker(parent, NodeFilter.SHOW_ALL, null);
		let seen = !fromChild;
		while (w.nextNode()) {
			const n = w.currentNode;
			if (!seen) {
				if (n === fromChild) seen = true;
				continue;
			}
			if (n.nodeType === Node.TEXT_NODE) return n;
		}
		return null;
	}
	function prevTextNodeFrom(parent, beforeChild) {
		const w = document.createTreeWalker(parent, NodeFilter.SHOW_ALL, null);
		let last = null;
		while (w.nextNode()) {
			const n = w.currentNode;
			if (beforeChild && n === beforeChild) break;
			if (n.nodeType === Node.TEXT_NODE) last = n;
		}
		return last;
	}
}

function isWordChar(ch) {
	// Simple ASCII-ish word chars. If you need better Unicode behavior, we can improve this.
	return /[A-Za-z0-9_]/.test(ch);
}

function expandStartToWordBoundary(range) {
	const node = range.startContainer;
	if (node.nodeType !== Node.TEXT_NODE) return;
	const text = node.textContent || "";
	let s = range.startOffset;
	while (s > 0 && isWordChar(text[s - 1])) s--;
	range.setStart(node, s);
}

function expandEndToWordBoundary(range) {
	const node = range.endContainer;
	if (node.nodeType !== Node.TEXT_NODE) return;
	const text = node.textContent || "";
	let e = range.endOffset;
	while (e < text.length && isWordChar(text[e])) e++;
	range.setEnd(node, e);
}


function createHighlight(selectedText, pageUrl, position, fragmentUrl) {
	const selection = window.getSelection();
	if (!selection.rangeCount) return;
	const range = selection.getRangeAt(0);

	const span = document.createElement("span");
	span.classList.add("highlighted");
	span.textContent = selectedText;
	span.style.backgroundColor = "yellow";
	span.style.cursor = "pointer";
	span.dataset.fragmentUrl = fragmentUrl || "";

	range.deleteContents();
	range.insertNode(span);

	// Store highlight info
	chrome.storage.local.get(["highlights"], data => {
		const highlights = data.highlights || {};
		const pageHighlights = highlights[pageUrl] || [];
		pageHighlights.push({ text: selectedText, fragmentUrl: fragmentUrl || null });
		highlights[pageUrl] = pageHighlights;
		chrome.storage.local.set({ highlights });
	});

	span.addEventListener("click", e => {
		e.stopPropagation();
		showLabelPicker(selectedText, pageUrl, {
			x: e.pageX,
			y: e.pageY
		}, span.dataset.fragmentUrl || null);
	});
}

function arrayBufferToBase64(buffer) {
	let binary = '';
	const bytes = new Uint8Array(buffer);
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const chunk = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode.apply(null, chunk);
	}
	return btoa(binary);
}

async function showLabelPicker(selectedText, pageUrl, position, fragmentUrl) {
	document.getElementById("ls-label-picker")?.remove();

	const picker = document.createElement("div");
	picker.id = "ls-label-picker";
	picker.textContent = "Loading labels...";
	Object.assign(picker.style, {
		position: "absolute",
		top: position.y + "px",
		left: position.x + "px",
		background: "white",
		border: "1px solid #ccc",
		borderRadius: "6px",
		boxShadow: "0 2px 10px rgba(0,0,0,0.2)",
		padding: "10px",
		zIndex: "999999",
		fontFamily: "sans-serif",
		minWidth: "120px"
	});
	document.body.appendChild(picker);

	const projectData = await chrome.storage.local.get(["selectedProject"]);
	const projectId = projectData.selectedProject;
	if (!projectId) {
		picker.textContent = "Select a project in popup first.";
		return;
	}

	chrome.runtime.sendMessage({ action: "getLabels", projectId }, response => {
		if (!response || response.error) {
			picker.textContent = "Error loading labels";
			return;
		}

		picker.textContent = "";
		response.labels.forEach(label => {
			const btn = document.createElement("button");
			btn.textContent = label;
			Object.assign(btn.style, {
				display: "block",
				width: "100%",
				margin: "4px 0",
				padding: "6px 10px",
				border: "none",
				borderRadius: "4px",
				background: "#1976d2",
				color: "#fff",
				cursor: "pointer",
				textAlign: "left"
			});
			btn.addEventListener("mouseenter", () => (btn.style.background = "#1259a7"));
			btn.addEventListener("mouseleave", () => (btn.style.background = "#1976d2"));

			btn.onclick = async () => {
				picker.remove();

				const pdfBlob = await generatePDFBlob();
				const arrayBuffer = await pdfBlob.arrayBuffer();

				function arrayBufferToBase64(buffer) {
					let binary = '';
					const bytes = new Uint8Array(buffer);
					const chunkSize = 0x8000; // 32KB per chunk
					for (let i = 0; i < bytes.length; i += chunkSize) {
						const chunk = bytes.subarray(i, i + chunkSize);
						binary += String.fromCharCode.apply(null, chunk);
					}
					return btoa(binary);
				}

				const base64PDF = arrayBufferToBase64(arrayBuffer);

				chrome.runtime.sendMessage({
					action: "saveHighlight",
					text: selectedText,
					label,
					pageUrl,
					fragmentUrl,
					pdfBase64: base64PDF,
					fileName: `snapshot_${Date.now()}.pdf`
				});

			};
			picker.appendChild(btn);
		});

		const cancel = document.createElement("button");
		cancel.textContent = "Cancel";
		Object.assign(cancel.style, {
			display: "block",
			width: "100%",
			marginTop: "6px",
			padding: "6px 10px",
			background: "#eee",
			border: "none",
			borderRadius: "4px",
			cursor: "pointer"
		});
		cancel.onclick = () => picker.remove();
		picker.appendChild(cancel);
	});
}

window.addEventListener("DOMContentLoaded", () => {
	const pageUrl = window.location.href;
	chrome.storage.local.get(["highlights"], data => {
		const highlights = data.highlights || {};
		const pageHighlights = highlights[pageUrl] || [];
		pageHighlights.forEach(({ text }) => {
			highlightAllOccurrences(text, pageUrl);
		});
	});
});

async function generatePDFBlob() {
	const html = document.documentElement.outerHTML;
	const blob = new Blob([html], { type: "application/pdf" });
	return blob;
}

function highlightAllOccurrences(text, pageUrl) {
	if (!text) return;

	const regex = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);

	const nodes = [];
	while (walker.nextNode()) nodes.push(walker.currentNode);

	nodes.forEach(node => {
		if (regex.test(node.textContent)) {
			const span = document.createElement("span");
			span.classList.add("highlighted");
			span.textContent = node.textContent;
			span.style.backgroundColor = "yellow";
			span.style.cursor = "pointer";
			node.replaceWith(span);

			span.addEventListener("click", e => {
				e.stopPropagation();
				showLabelPicker(text, pageUrl, { x: e.pageX, y: e.pageY });
			});
		}
	});
}

async function capturePageAsPDF() {
	return new Promise((resolve, reject) => {
		chrome.runtime.sendMessage({ action: "capturePDF" }, response => {
			if (response && response.success) resolve(response.pdfData);
			else reject("Failed to capture PDF");
		});
	});
}

function showToast(text, isError) {
	const existing = document.getElementById("ls-toast-message");
	if (existing) existing.remove();

	const toast = document.createElement("div");
	toast.id = "ls-toast-message";
	toast.textContent = text;
	Object.assign(toast.style, {
		position: "fixed",
		bottom: "20px",
		right: "20px",
		padding: "8px 14px",
		backgroundColor: isError ? "#f44336" : "#4caf50",
		color: "#fff",
		borderRadius: "4px",
		boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
		zIndex: 999999,
		fontFamily: "system-ui, sans-serif",
		fontSize: "13px",
		opacity: "0",
		transform: "translateY(10px)",
		transition: "opacity 0.25s ease, transform 0.25s ease"
	});

	document.body.appendChild(toast);
	requestAnimationFrame(() => {
		toast.style.opacity = "1";
		toast.style.transform = "translateY(0)";
	});

	setTimeout(() => {
		toast.style.opacity = "0";
		toast.style.transform = "translateY(10px)";
		setTimeout(() => toast.remove(), 250);
	}, 2500);
}
