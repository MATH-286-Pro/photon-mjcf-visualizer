const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const readline = require('node:readline')
const { spawn } = require('node:child_process')

const messages = require('./strings.json')
const config = () => vscode.workspace.getConfiguration('photonMJCF')
const canonical = file => { try { return fs.realpathSync(file) } catch { return file } }

function interpreter(root, uri) {
    const configured = config().get('pythonPath')
    if (configured && path.isAbsolute(configured)) return configured
    const local = path.join(root, 'runtime.json')
    if (fs.existsSync(local)) {
        const python = JSON.parse(fs.readFileSync(local, 'utf8')).python
        if (fs.existsSync(python)) return python
    }
    const folder = vscode.workspace.getWorkspaceFolder(uri)
    if (folder) {
        const python = path.join(folder.uri.fsPath, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
        if (fs.existsSync(python)) return python
    }
    return process.platform === 'win32' ? 'python' : 'python3'
}

function preview(root, panel, uri, language, setLanguage) {
    const view = panel.webview
    const nonce = crypto.randomBytes(20).toString('hex')
    const media = view.asWebviewUri(vscode.Uri.file(path.join(root, 'media')))
    const send = data => view.postMessage(data)
    let worker, timer, pending, busy, seq = 0
    let files = new Set([canonical(uri.fsPath)])
    function stop() {
        clearTimeout(timer)
        const child = worker
        worker = pending = undefined
        busy = false
        child?.kill()
    }
    function update() {
        if (!worker || busy || !pending || !worker.stdin.writable) return
        busy = true
        worker.stdin.write(JSON.stringify(pending) + '\n')
        pending = undefined
    }
    function launch() {
        stop()
        const id = ++seq
        send({type: 'loading', id, name: path.basename(uri.fsPath)})
        const child = spawn(interpreter(root, uri), ['-I', '-B', '-u', path.join(root,'worker.py'), uri.fsPath],
                            {cwd:root, windowsHide:true, shell:false})
        worker = child
        let errors = '', failed = false
        const error = (message, key='failed') => {
            if (child !== worker || failed) return
            failed = true
            send({type:'error', message, key, id})
        }
        child.on('error', e => error(e.message, 'python'))
        child.stdin.on('error', e => error(e.message))
        child.stderr.on('data', b => { errors = (errors + b).slice(-2000) })
        child.on('close', () => error(errors, 'exited'))
        readline.createInterface({input:child.stdout, crlfDelay:Infinity}).on('line', line => {
            if (worker !== child || !line.startsWith('{')) return
            try {
                const msg = JSON.parse(line)
                if (msg.type === 'error') return error(msg.message, msg.key)
                if (msg.type === 'model') files = new Set(msg.files)
                if (msg.type === 'pose') { busy = false; update() }
                send({...msg, id})
            } catch (e) { error(e.message) }
        })
    }
    const messages = view.onDidReceiveMessage(msg => {
        if (msg.type === 'language') setLanguage(msg.language)
        if (msg.type === 'ready' || msg.type === 'reload') launch()
        if (msg.type === 'pose' && msg.id === seq) { pending = {values:msg.values, linked:msg.linked, solve:msg.solve, driver:msg.driver, revision:msg.revision}; update() }
    })
    const saves = vscode.workspace.onDidSaveTextDocument(doc => {
        if (!config().get('reloadOnSave') || !files.has(canonical(doc.uri.fsPath))) return
        clearTimeout(timer)
        timer = setTimeout(launch, 180)
    })
    panel.onDidDispose(() => { stop(); saves.dispose(); messages.dispose() })
    view.html = fs.readFileSync(path.join(root, 'view.html'), 'utf8')
        .replaceAll('__LANG__', language === 'zh' ? 'zh-CN' : 'en')
        .replaceAll('__CSP__', view.cspSource).replaceAll('__MEDIA__', media.toString()).replaceAll('__NONCE__',nonce)
}

exports.activate = context => {
    const panels = new Map()
    let language = context.globalState.get('previewLanguage') === 'zh' ? 'zh' : 'en'
    const text = key => messages[key][language === 'zh' ? 1 : 0]
    function setLanguage(next) {
        if (!['en', 'zh'].includes(next) || next === language) return
        language = next
        context.globalState.update('previewLanguage', next)
        for (const panel of panels.values()) panel.webview.postMessage({type:'language', language})
    }
    context.subscriptions.push(vscode.commands.registerCommand('photonMJCF.preview', async resource => {
        const editor = vscode.window.activeTextEditor
        const uri = resource || editor?.document.uri
        if (!uri || uri.scheme !== 'file' || !/\.xml$/i.test(uri.fsPath))
            return vscode.window.showInformationMessage(text('local'))
        if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage(text('trusted'))
        const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString())
        if (doc?.isDirty) vscode.window.showInformationMessage(text('unsaved'))
        const key = canonical(uri.fsPath)
        if (panels.has(key)) return panels.get(key).reveal(undefined, true)
        const panel = vscode.window.createWebviewPanel('photonMJCF', 'MJCF · ' + path.basename(uri.fsPath),
            {viewColumn:vscode.ViewColumn.Beside, preserveFocus:true},
            {enableScripts:true, retainContextWhenHidden:true,
             localResourceRoots:[vscode.Uri.file(path.join(context.extensionPath,'media'))]})
        panels.set(key, panel)
        context.subscriptions.push(panel)
        panel.onDidDispose(() => panels.delete(key))
        preview(context.extensionPath, panel, uri, language, setLanguage)
    }))
}
