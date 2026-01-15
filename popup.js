document.addEventListener("DOMContentLoaded", () => {
    const baseUrlInput = document.getElementById("baseUrl");
    const tokenInput = document.getElementById("apiToken");
    const saveSettingsBtn = document.getElementById("saveSettingsBtn");
    const select = document.getElementById("projectSelect");
    const status = document.getElementById("status");

    // Load stored settings
    chrome.storage.local.get(["labelStudioUrl", "labelStudioToken", "selectedProject"], (data) => {
        if (data.labelStudioUrl) baseUrlInput.value = data.labelStudioUrl;
        if (data.labelStudioToken) tokenInput.value = data.labelStudioToken;

        // If both are present, load projects automatically
        if (data.labelStudioUrl && data.labelStudioToken) {
            loadProjects(data.labelStudioUrl, data.labelStudioToken, data.selectedProject);
        }
    });

    // Save URL + token button
    saveSettingsBtn.addEventListener("click", () => {
        const url = baseUrlInput.value.trim();
        const token = tokenInput.value.trim();
        if (!url || !token) {
            status.textContent = "Please enter both the base URL and API token.";
            return;
        }

        chrome.storage.local.set({ labelStudioUrl: url, labelStudioToken: token }, () => {
            status.textContent = "Settings saved!";
            loadProjects(url, token);
        });
    });

    // Save selected project
    select.addEventListener("change", () => {
        chrome.storage.local.set({ selectedProject: select.value });
    });

    // Load projects helper
    function loadProjects(baseUrl, token, savedProjectId) {
        status.textContent = "Loading projects...";
        chrome.runtime.sendMessage({ action: "getProjects", baseUrl, token }, (response) => {
            if (!response || response.error) {
                status.textContent = "Failed to load projects (check URL or token)";
                return;
            }

            const projects = Array.isArray(response)
                ? response
                : (response.results || []);
            select.innerHTML = "";

            if (!projects.length) {
                select.innerHTML = "<option>(no projects)</option>";
                status.textContent = "No projects found";
                return;
            }

            projects.forEach(project => {
                const option = document.createElement("option");
                option.value = project.id;
                option.textContent = project.title || `Project ${project.id}`;
                select.appendChild(option);
            });

            if (savedProjectId && select.querySelector(`option[value="${savedProjectId}"]`)) {
                select.value = savedProjectId;
            }

            status.textContent = `Loaded ${projects.length} projects`;
        });
    }
});
