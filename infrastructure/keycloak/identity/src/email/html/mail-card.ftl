<#ftl output_format="HTML">
<#macro card heading intro button>
<!DOCTYPE html>
<html lang="${.locale?keep_before("_")}" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="x-apple-disable-message-reformatting">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>${heading}</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:AllowPNG/>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
    body { margin: 0 !important; padding: 0 !important; width: 100% !important; background-color: #F4F5F7; }
    a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }
    @media only screen and (max-width: 600px) {
      .email-outer { padding: 16px 12px !important; }
      .email-header { padding: 18px 20px !important; }
      .email-body { padding: 24px 20px !important; }
      .email-footer { padding: 16px 20px !important; }
      .otp-code { font-size: 28px !important; letter-spacing: 6px !important; }
      .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
      .stack-col { display: block !important; width: 100% !important; padding-left: 0 !important; padding-right: 0 !important; padding-bottom: 10px !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#F4F5F7; font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#111827;">
  <!-- Preheader -->
  <div style="display:none; font-size:1px; color:#F4F5F7; line-height:1px; max-height:0px; max-width:0px; opacity:0; overflow:hidden; mso-hide:all;">
    ${intro}&#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp; &#847; &zwnj; &nbsp;
  </div>

  <!-- Внешний контейнер -->
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F4F5F7; width:100%;">
    <tr>
      <td align="center" class="email-outer" style="padding:36px 16px;">
        <!--[if mso]>
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" align="center">
        <tr><td>
        <![endif]-->

        <!-- Карточка письма -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px; width:100%; background-color:#FFFFFF; border:1px solid #E5E7EB; border-radius:12px; border-collapse:separate; overflow:hidden;">
          <!-- Шапка -->
          <tr>
            <td class="email-header" style="padding:20px 32px; background-color:#FFFFFF; border-bottom:1px solid #E5E7EB;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle" style="font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:10px;">
                          <img src="https://platform.imbc.kz/favicon.png" alt="IMBC" width="28" height="28" style="display:block; width:28px; height:28px; border:0; border-radius:6px; font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size:14px; font-weight:700; color:#111827;">
                        </td>
                        <td valign="middle" style="font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size:16px; font-weight:700; letter-spacing:0.2px; color:#111827; line-height:20px;">
                          IMBC
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td align="right" valign="middle" style="font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size:12px; line-height:18px; color:#6B7280; white-space:nowrap;">
                    ${msg("v2.brand")}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Основной контент -->
          <tr>
            <td class="email-body" style="padding:28px 32px 32px 32px; font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size:15px; line-height:22px; color:#111827;">

              <h1 style="margin:0 0 10px 0; font-size:20px; line-height:28px; font-weight:600; color:#111827;">
                ${heading}
              </h1>
              <p style="margin:0 0 20px 0; font-size:15px; line-height:22px; color:#4B5563;">
                ${intro}
              </p>

              <#if user?? && user.email?has_content><p style="padding:12px 16px;background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px">${msg("v2.account")}: <strong>${user.email}</strong></p></#if>
              <p>${msg("v2.expiry",linkExpirationFormatter(linkExpiration))}</p>
              <#nested>
              <p style="color:#6B7280">${msg("v2.ignore")}</p>

              <!-- Основная кнопка CTA (опционально) -->
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0 0;">
                <tr>
                  <td align="center" style="border-radius:8px; background-color:#2563EB;">
                    <a href="${link}" target="_blank" class="cta-btn" style="display:inline-block; padding:11px 20px; font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size:14px; line-height:20px; font-weight:600; color:#FFFFFF; text-decoration:none; border-radius:8px; background-color:#2563EB; border:1px solid #2563EB;">
                      ${button}
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Резервная текстовая ссылка -->
              <p style="margin:16px 0 0 0; font-size:12px; line-height:18px; color:#6B7280; word-break:break-all;">
                ${msg("v2.fallback")} <a href="${link}" target="_blank" style="color:#2563EB; text-decoration:underline;">${link}</a>
              </p>

            </td>
          </tr>

          <!-- Футер -->
          <tr>
            <td class="email-footer" style="padding:18px 32px; background-color:#F9FAFB; border-top:1px solid #E5E7EB; font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size:12px; line-height:18px; color:#6B7280;">

              <p style="margin:0 0 6px 0;">${msg("v2.footer")}</p>
              <p style="margin:0;">
                ${msg("v2.support")} <a href="mailto:support@imbc.kz" style="color:#2563EB; text-decoration:none; font-weight:500;">support@imbc.kz</a>
                &nbsp;&middot;&nbsp;
                <a href="https://platform.imbc.kz" style="color:#6B7280; text-decoration:none;">platform.imbc.kz</a>
                &nbsp;&middot;&nbsp; &copy; ${.now?string("yyyy")} IMBC
              </p>
            </td>
          </tr>
        </table>

        <!--[if mso]>
        </td></tr>
        </table>
        <![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>
</#macro>
