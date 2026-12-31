"""Package the offline webview as a local VSIX. Run via npm run package."""
import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

parser = argparse.ArgumentParser()
parser.add_argument("--python", type=Path, help="Optional Python interpreter for a machine-local build")
args = parser.parse_args()
if args.python and not args.python.is_file():
    parser.error("Interpreter does not exist")
pkg = json.loads(s=Path("package.json").read_text())
filename = f"{pkg['name']}-{pkg['version']}.vsix"
if args.python:
    filename = filename.removesuffix(".vsix") + "-local.vsix"
manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="{pkg['name']}" Version="{pkg['version']}" Publisher="{pkg['publisher']}"/>
    <DisplayName>{pkg['displayName']}</DisplayName>
    <Description xml:space="preserve">{pkg['description']}</Description>
    <Categories>Visualization,Other</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{pkg['engines']['vscode']}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
  </Assets>
</PackageManifest>"""
types = dict(png="image/png", xml="text/xml", vsixmanifest="text/xml", json="application/json", js="application/javascript",
             css="text/css", html="text/html", py="text/plain", txt="text/plain", md="text/markdown")
with ZipFile(file=filename, mode="w", compression=ZIP_DEFLATED) as out:
    out.writestr("extension.vsixmanifest", manifest)
    out.writestr("[Content_Types].xml",
                 '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
                 ''.join(f'<Default Extension="{ext}" ContentType="{typ}"/>' for ext, typ in types.items()) +
                 '</Types>')
    for name in ("package.json", "package.nls.json", "package.nls.zh-cn.json", "strings.json",
                 "extension.js", "worker.py", "view.html", "media/viewer.js",
                 "media/viewer.css", "docs/preview.png", "examples/arm.xml", "examples/fourbar.xml", "README.md"):
        out.write(filename=name, arcname="extension/" + name)
    out.write(filename="node_modules/three/LICENSE", arcname="extension/THREE-LICENSE.txt")
    if args.python:
        out.writestr("extension/runtime.json", json.dumps(obj=dict(python=str(args.python.absolute()))))
print(filename)
