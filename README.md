# Sophidesk Assist

This QA prototype uses the session contract in Sophidesk backend `qa` at `acbb3fa` and the Assist page in Sophidesk UI `main` at `2598251`. The agent creates a private invite from an active ticket, the customer opens the installed Windows app from the invite, and screen sharing starts only after local approval. A separate checkbox grants mouse and keyboard access for that session.

## Deploy the relay to a QA server

Choose a dedicated HTTPS origin for Assist. Put the relay behind a TLS-terminating reverse proxy that forwards requests to port 8080. Preserve the Content-Security-Policy header and allow same-origin requests to `/sessions`. Keep the proxy's upstream port private and avoid logging Authorization headers or request/response bodies.

1. Configure the relay with `ASSIST_ORIGIN` set to its public HTTPS origin, `SOPHIDESK_ORIGIN` set to the browser UI's exact HTTPS origin, and `ASSIST_SERVICE_KEY` set to a random base64url secret of at least 43 characters.
2. Run `node server.mjs` or build the included Dockerfile. For Docker, publish port 8080 on loopback for a local reverse proxy, or place the proxy on the same private network.
3. Set the same `ASSIST_ORIGIN` and `ASSIST_SERVICE_KEY` on the Sophidesk backend. The backend creates invitations server-to-server. Keep the service key out of browser configuration.
4. Apply `ui-main.patch` to Sophidesk UI `main` to update the invitation and consent instructions.

## Deploy to AWS EC2 from GitHub Actions

Prepare a Linux EC2 instance managed by Systems Manager, with the SSM agent online, the appropriate instance profile, and Docker, curl, and tar installed. Configure an HTTPS reverse proxy to forward the public Assist origin to `127.0.0.1:8080`. Only expose the proxy publicly.

Create `/etc/sophidesk-assist/assist.env` on EC2, owned by root with mode 0600. Put `ASSIST_ORIGIN`, `SOPHIDESK_ORIGIN`, and `ASSIST_SERVICE_KEY` there as Docker env-file entries. Keep the service key on EC2 and the Sophidesk backend.

Create a GitHub environment named `ec2`, restrict it to `main`, and configure environment variables `AWS_REGION`, `AWS_DEPLOY_ROLE_ARN`, and `EC2_INSTANCE_ID`. Configure the AWS GitHub OIDC role trust with audience `sts.amazonaws.com` and exact subject `repo:voipbirdsupport/Sophidesk-Assist:environment:ec2`. Scope `ssm:SendCommand` to `AWS-RunShellScript` and your target instance. The role also needs `ssm:GetCommandInvocation` to check deployment status.

Run **Deploy Assist to EC2** from GitHub Actions on `main`. It builds the selected commit on EC2, starts it behind the loopback port, checks the local HTTP endpoint, and restores the old container if startup or the health check fails. Restarting the relay ends active sessions.

## Install on a Windows QA PC

Keep `SophiAssist.exe` and `Install-SophiAssist.ps1` together. With the Windows user's permission, run the following in a PowerShell session under that user's account, substituting your Assist origin.

```powershell
.\Install-SophiAssist.ps1 -AssistOrigin https://assist.example.com
```

The installer copies the app into that user's LocalAppData and registers the `sophiassist:` link for that account. The guest invitation page opens the registered app using the browser's normal external-app prompt. The app connects to the HTTPS origin selected during installation. Build for Windows x64 with .NET 8 using `dotnet publish windows/SophiAssist.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true`.

## Verify before customer rollout

Use two test devices and a test ticket. Verify the browser's app-launch prompt, view-only consent, full-desktop sharing, separate input consent, stop from both sides, disconnect on loss of connectivity, and rejection of used or expired links. Test multiple monitors and mixed DPI. Treat the delivered binary as an unsigned QA build, and sign the Windows release with your organization’s certificate before distribution.

Sessions are held in memory and end when the relay restarts. Invite links expire after ten minutes, can be consumed once, and bind to distinct viewer and app credentials. The relay keeps the latest JPEG in memory and does not record sessions. This build streams about four frames per second and supports left/right clicks and a limited keyboard set. It needs live Windows and browser verification before production.
