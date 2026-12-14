/**
 * The converter options that depend on VS Code: unsaved editor text, and the list of known commands and parameter rules for the
 * unknown-command and parameter-count checks (from the command database plus the setting "stosStudio.knownCommands").
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import { loadCommands, statementWords, activeCommands, StosCommand } from './commanddb';
import { ConvertOptions } from './converter';
import { buildParamRules, ParamRule } from './paramcheck';

let databaseFile: string | undefined;
let commands: StosCommand[] | undefined;
let rules: ParamRule[] | undefined;
let rulesFor = '';   // the extensions list the cached rules were built for

/** Tell this module where the command database is (called once when the extension starts). */
export function registerChecks(context: vscode.ExtensionContext): void {
    databaseFile = context.asAbsolutePath('data/stos-commands.json');
}

/** The text of a source file: what is on screen if it is open in the editor (saved or not), else the file. */
export function readEditorText(file: string): string {
    return vscode.workspace.textDocuments.find(d => d.uri.fsPath === file)?.getText() ?? fs.readFileSync(file, 'utf8');
}

/** Converter options for a project folder. */
export function convertOptionsFor(folder: vscode.WorkspaceFolder): ConvertOptions {
    const options: ConvertOptions = { readText: readEditorText };
    const section = vscode.workspace.getConfiguration('stosStudio', folder.uri);
    const unknown = section.get<boolean>('checkUnknownCommands') ?? true;
    const counts = section.get<boolean>('checkParameterCounts') ?? true;
    if (databaseFile && (unknown || counts)) {
        try {
            commands ??= loadCommands(databaseFile);
            // only the commands of the extensions the user switched on count as known
            const extensions = section.get<string[]>('extensions') ?? [];
            const active = activeCommands(commands, extensions);
            if (unknown) { options.knownCommands = statementWords(active, section.get<string[]>('knownCommands') ?? []); }
            if (counts) {
                if (rulesFor !== JSON.stringify(extensions)) { rules = undefined; rulesFor = JSON.stringify(extensions); }
                options.paramRules = rules ??= buildParamRules(active);
            }
        } catch { /* no database: no check */ }
    }
    return options;
}
