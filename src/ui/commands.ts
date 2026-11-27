// Pieces the setup screens share: a command to copy into Terminal, and opening a Mac app.
import { spawn } from "node:child_process";
import { Notice } from "obsidian";

/** The command in a monospace box with a Copy button on its right. */
export function renderCommand(el: HTMLElement, command: string): void {
	const box = el.createDiv({ cls: "prosefix-command" });
	box.createEl("code", { text: command });
	const button = box.createEl("button", { text: "Copy" });
	button.addEventListener("click", () => {
		navigator.clipboard.writeText(command).then(
			() => new Notice("Copied. Paste it into Terminal and press Return."),
			() => new Notice("Copying failed. Select the command and copy it yourself."),
		);
	});
}

/** Opens a Mac app by name, such as "Terminal", and says so in plain words if it can't. */
export function openApp(name: string): void {
	const failed = (): void => {
		new Notice(`${name} didn't open. Open it from the Applications folder.`);
	};
	try {
		const child = spawn("open", ["-a", name], { detached: true, stdio: "ignore" });
		child.on("error", failed);
		child.on("exit", (code) => {
			if (code !== 0) failed();
		});
		child.unref();
	} catch {
		failed();
	}
}
