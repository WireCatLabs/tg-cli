/**
 * Synthetic t.me pages, written by hand after the structure of the public preview's markup (class names and nesting
 * as t.me served them on 2026-12-14). Every name, number and text here is invented.
 */

const view = (channelId: number) => Buffer.from(JSON.stringify({ c: -channelId, p: 1, t: 1 })).toString("base64url")

export const channelPreview = ({
  username,
  title,
  description,
  subscribers,
  channelId,
  posts,
}: {
  username: string
  title: string
  description: string
  subscribers: string
  channelId: number
  posts: { id: number; html: string; at: string; views?: string; forwardedFrom?: string }[]
}) => `<!DOCTYPE html>
<html><head><meta property="og:title" content="${title}"></head><body>
<div class="tgme_channel_info">
  <div class="tgme_channel_info_header">
    <div class="tgme_channel_info_header_title_wrap">
<div class="tgme_channel_info_header_title"><span dir="auto">${title}</span></div>
    </div>
    <div class="tgme_channel_info_header_username"><a href="https://t.me/${username}">@${username}</a></div>
  </div>
  <div class="tgme_channel_info_description">${description}</div>
  <div class="tgme_channel_info_counters"><div class="tgme_channel_info_counter"><span class="counter_value">${subscribers}</span> <span class="counter_type">subscribers</span></div><div class="tgme_channel_info_counter"><span class="counter_value">12</span> <span class="counter_type">photos</span></div></div>
</div>
<section class="tgme_channel_history js-message_history">
${posts
  .map(
    (
      post,
    ) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="${username}/${post.id}" data-view="${view(channelId)}">
  <div class="tgme_widget_message_bubble">
${post.forwardedFrom ? `<div class="tgme_widget_message_forwarded_from accent_color">Forwarded from <a class="tgme_widget_message_forwarded_from_name" href="https://t.me/${post.forwardedFrom}/7"><span dir="auto">Somebody</span></a></div>` : ""}
<div class="tgme_widget_message_text js-message_text" dir="auto">${post.html}</div>
<div class="tgme_widget_message_footer compact js-message_footer"><div class="tgme_widget_message_info short js-message_info"><span class="tgme_widget_message_views">${post.views ?? "1.2K"}</span><span class="copyonly"> views</span><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/${username}/${post.id}"><time datetime="${post.at}" class="time">10:00</time></a></span></div></div>
  </div>
</div></div>`,
  )
  .join("\n")}
</section>
</body></html>`

export const pageCard = ({ title, extra, description }: { title: string; extra: string; description?: string }) =>
  `<!DOCTYPE html>
<html><head><meta property="og:title" content="${title}"></head><body>
<div class="tgme_page">
<div class="tgme_page_photo"></div>
<div class="tgme_page_title" dir="auto">
  <span dir="auto">${title}</span>
</div>
<div class="tgme_page_extra">${extra}</div>
${description === undefined ? "" : `<div class="tgme_page_description" dir="auto">${description}</div>`}
<div class="tgme_page_action"><a class="tgme_action_button_new shine" href="tg://resolve?domain=x">View in Telegram</a></div>
</div>
</body></html>`

/** What t.me answers for a name nobody has: a page with no title block. */
export const missingPage = `<!DOCTYPE html>
<html><head><meta property="og:title" content="Telegram: Contact @nobody"></head><body>
<div class="tgme_page"><div class="tgme_page_action"><a class="tgme_action_button_new" href="tg://resolve?domain=nobody">Send Message</a></div></div>
</body></html>`
