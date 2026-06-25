// Web configuration editor — styled after NyaMisty/pushoo-chan.
//
// A single full-screen Ace editor (monokai theme, yaml mode). jQuery + Ace are
// loaded from cdnjs. Ctrl-S saves. There is no password box: authentication is
// HTTP Basic Auth, handled natively by the browser.
//
// The editor lives on ONE endpoint (the configured management.config_path):
//   GET  {path} -> this page, with the current config embedded (no /download)
//   POST {path} -> save the edited config (no /upload)
// Save therefore POSTs to window.location.pathname — the very endpoint the
// editor was served from.

export function getEditorHtml(configYaml: string): string {
  // Embed the YAML as a JS string; escape "<" so a stray "</script>" in the
  // config can never break out of the script tag.
  const embedded = JSON.stringify(configYaml).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<title>simple-apiproxy Config Edit</title>
<style type="text/css" media="screen">
    #editor {
        position: absolute;
        top: 0;
        right: 0;
        bottom: 0;
        left: 0;
    }
</style>
</head>
<body>

<div id="editor"></div>

<script src="https://cdnjs.cloudflare.com/ajax/libs/jquery/3.6.0/jquery.min.js" type="text/javascript" charset="utf-8"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/ace/1.4.14/ace.js" type="text/javascript" charset="utf-8"></script>
<script>
    var editor = ace.edit("editor");
    editor.setTheme("ace/theme/monokai");
    editor.session.setMode("ace/mode/yaml");
    editor.setValue(${embedded});
    editor.navigateFileStart();

    editor.commands.addCommand({
        name: 'Save',
        bindKey: {win: 'Ctrl-S',  mac: 'Command-S'},
        exec: function(editor) {
            $.ajax({
                type: 'POST',
                url: window.location.pathname,
                data: editor.getValue(),
                dataType: "text",
                contentType: "text/plain",
                xhrFields: {
                    withCredentials: true
                }
            }).done(function(data) {
                alert("Successfully saved config! server return: " + data)
            }).fail(function(err) {
                // err is a jqXHR object — surface the server's response body
                // (e.g. "Invalid YAML: ...") instead of "[object Object]".
                var msg = (err && (err.responseText || err.statusText)) || ("HTTP " + (err && err.status));
                alert("Failed to save config! server return: " + msg)
            })
        },
        readOnly: true
    });
</script>
</body>
</html>`;
}
