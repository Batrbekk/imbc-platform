<#ftl output_format="HTML">
<#import "mail-card.ftl" as mail>
<#if requiredActions?? && requiredActions?seq_contains("VERIFY_EMAIL")>
<@mail.card heading=msg("v2.invite") intro=msg("v2.intro") button=msg("v2.activate")>
<#if requiredActions?seq_contains("UPDATE_PASSWORD") && user.attributes.imbcMigratedInvitation?? && user.attributes.imbcMigratedInvitation == "true">
<p>${msg("migratedReviewBody")}</p>
</#if>
</@mail.card>
<#else>
<@mail.card heading=msg("passwordResetSubject") intro=msg("v2.reset") button=msg("v2.change") />
</#if>
