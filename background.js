chrome.runtime.onInstalled.addListener(() => {
	chrome.contextMenus.create({
		id: "highlightText",
		title: "Highlight Text (Save to Label Studio)",
		contexts: ["selection"]
	});
});

chrome.runtime.onStartup.addListener(() => {
	chrome.contextMenus.create({
		id: "highlightText",
		title: "Highlight Text (Save to Label Studio)",
		contexts: ["selection"]
	});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
	if (info.menuItemId !== "highlightText") return;
	chrome.tabs.sendMessage(tab.id, { action: "captureSelection" }, () => {
		if (chrome.runtime.lastError) {
			console.warn("Could not reach content script:", chrome.runtime.lastError.message);
		}
	});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	console.log("📨 BG received:", message.action);

	if (message.action === "showLabelPicker" || message.action === "createHighlight") {
		if (sender.tab && sender.tab.id) {
			chrome.tabs.sendMessage(sender.tab.id, message, () => {
				if (chrome.runtime.lastError)
					console.warn("Could not deliver message:", chrome.runtime.lastError.message);
			});
		}
		return;
	}

	if (message.action === "getLabels") {
		const { projectId } = message;

		chrome.storage.local.get(["labelStudioUrl", "labelStudioToken"], async data => {
			const { labelStudioUrl, labelStudioToken } = data;
			if (!labelStudioUrl || !labelStudioToken || !projectId) {
				sendResponse({ error: "Missing Label Studio settings" });
				return;
			}

			try {
				const res = await fetch(`${labelStudioUrl}/api/projects/${projectId}/`, {
					headers: {
						"Authorization": labelStudioToken,
						"Content-Type": "application/json"
					}
				});
				if (!res.ok) throw new Error("Failed to fetch project");

				const json = await res.json();
				let labels = [];
				let fromName = "label";
				let toName = "text";

				if (json.parsed_label_config) {
					const firstBlock = Object.values(json.parsed_label_config)[0];
					if (firstBlock) {
						if (firstBlock.labels) labels = firstBlock.labels;
						else if (firstBlock.labels_attrs)
							labels = Object.keys(firstBlock.labels_attrs);
						if (firstBlock.to_name && firstBlock.to_name[0])
							toName = firstBlock.to_name[0];
						const key = Object.keys(json.parsed_label_config)[0];
						fromName = key;
					}
				}

				if (!labels.length && json.label_config) {
					let xml = json.label_config;
					if (typeof xml === "string" && xml.includes("&lt;")) {
						xml = xml
							.replace(/&lt;/g, "<")
							.replace(/&gt;/g, ">")
							.replace(/&quot;/g, '"')
							.replace(/&apos;/g, "'")
							.replace(/&amp;/g, "&");
					}
					labels = [...xml.matchAll(/<Label[^>]+value="([^"]+)"/g)].map(m => m[1]);
				}

				chrome.storage.local.set({ ls_fromName: fromName, ls_toName: toName });
				sendResponse({ labels, fromName, toName });
			} catch (err) {
				console.error("Error fetching labels:", err);
				sendResponse({ error: err.message });
			}
		});
		return true;
	}

	if (message.action === "saveHighlight") {
		const { text, label, pageUrl, fragmentUrl, taskId } = message;
		const safeFragmentUrl = (typeof fragmentUrl === "string" && fragmentUrl.trim()) ? fragmentUrl : null;
		console.log("Saving annotation:", text, label);

		chrome.storage.local.get(
			["labelStudioUrl", "labelStudioToken", "selectedProject", "ls_fromName", "ls_toName"],
			async data => {
				const { labelStudioUrl, labelStudioToken, selectedProject, ls_fromName, ls_toName } = data;

				if (!labelStudioUrl || !labelStudioToken || !selectedProject) {
					if (sender.tab)
						chrome.tabs.sendMessage(sender.tab.id, {
							action: "showToast",
							success: false,
							message: "Label Studio settings missing"
						});
					return;
				}

				try {
					let currentTaskId = taskId;

					if (!currentTaskId) {
						let uploadedFilePath = null;

						// if (message.pdfBase64) {
						// 	try {
						// 		const binary = atob(message.pdfBase64);
						// 		const array = Uint8Array.from(binary, c => c.charCodeAt(0));
						// 		const file = new Blob([array], { type: "application/pdf" });
						// 		const formData = new FormData();
						// 		formData.append("file", file, message.fileName);

						// 		const uploadRes = await fetch(
						// 			`${labelStudioUrl}/api/projects/${selectedProject}/import`,
						// 			{
						// 				method: "POST",
						// 				headers: {
						// 					"Authorization": labelStudioToken
						// 				},
						// 				body: formData
						// 			}
						// 		);

						// 		if (!uploadRes.ok) {
						// 			const text = await uploadRes.text();
						// 			console.error("Upload failed response:", text);
						// 			throw new Error(`Failed to upload PDF snapshot (${uploadRes.status})`);
						// 		}

						// 		const uploadJson = await uploadRes.json();
						// 		console.log("📦 Import response:", uploadJson);

						// 		const uploadedTask = Array.isArray(uploadJson)
						// 			? uploadJson[0]
						// 			: uploadJson;

						// 		uploadedFilePath =
						// 			uploadedTask.file_upload ||
						// 			(uploadedTask.data && uploadedTask.data.pdf_snapshot) ||
						// 			null;

						// 		if (uploadedTask.id) {
						// 			await fetch(
						// 				`${labelStudioUrl}/api/tasks/${uploadedTask.id}/`,
						// 				{
						// 					method: "DELETE",
						// 					headers: { "Authorization": labelStudioToken }
						// 				}
						// 			);
						// 			console.log(`🧹 Deleted temporary upload task ${uploadedTask.id}`);
						// 		}

						// 		console.log("📄 Uploaded PDF to Label Studio:", uploadedFilePath);
						// 	} catch (err) {
						// 		console.error("PDF upload failed:", err);
						// 	}
						// }


						const createRes = await fetch(
							`${labelStudioUrl}/api/projects/${selectedProject}/tasks/`,
							{
								method: "POST",
								headers: {
									"Authorization": labelStudioToken,
									"Content-Type": "application/json"
								},
								body: JSON.stringify({
									data: {
										text,
										source: safeFragmentUrl || pageUrl,
										source_page: pageUrl,
										pdf_snapshot: uploadedFilePath || null
									}
								})
							}
						);
						if (!createRes.ok) throw new Error("Failed to create task");
						const task = await createRes.json();
						currentTaskId = task.id;
						console.log("✅ Created task:", currentTaskId);
					}

					const annRes = await fetch(
						`${labelStudioUrl}/api/tasks/${currentTaskId}/annotations/`,
						{
							method: "POST",
							headers: {
								"Authorization": labelStudioToken,
								"Content-Type": "application/json"
							},
							body: JSON.stringify({
								result: [
									{
										value: { choices: [label] },
										from_name: ls_fromName || "sentiment",
										to_name: ls_toName || "text",
										type: "choices"
									}
								]
							})
						}
					);

					if (!annRes.ok) throw new Error("Failed to add annotation");

					if (sender.tab)
						chrome.tabs.sendMessage(sender.tab.id, {
							action: "showToast",
							success: true,
							message: `✅ “${label}” annotation sent`
						});
				} catch (err) {
					console.error("Error sending annotation:", err);
					if (sender.tab)
						chrome.tabs.sendMessage(sender.tab.id, {
							action: "showToast",
							success: false,
							message: "Failed to send annotation"
						});
				}
			}
		);
	}

	if (message.action === "capturePDF") {
		chrome.tabs.print({ printBackground: true }, async pdfData => {
			if (!pdfData) {
				sendResponse({ success: false });
				return;
			}
			sendResponse({ success: true, pdfData });
		});
		return true;
	}

	if (message.action === "getProjects") {
		const baseUrl = message.baseUrl || "http://localhost:8080";
		const token = message.token || "";

		fetch(`${baseUrl}/api/projects/`, {
			headers: {
				"Authorization": `${token}`,
				"Content-Type": "application/json"
			}
		})
			.then(async res => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const json = await res.json();
				const projects = Array.isArray(json)
					? json
					: (json.results || []);
				sendResponse(projects);
			})
			.catch(err => {
				console.error("Error fetching projects:", err);
				sendResponse({ error: true });
			});

		return true;
	}

});
