// The one place for every word DoneYet shows. Server and page both import
// this, so a string is never typed twice. No node/bun-specific import here.
import { isEveryDay, type RepeatUnit, type Schedule } from "./constants";

export type Lang = "en" | "vi";

type Entry = { en: string; vi: string };

const STRINGS = {
  // Join — pick name (frame 01)
  "join.whoAreYou": { en: "Who are you?", vi: "Bạn là ai?" },
  "join.pickLine": { en: "Pick your name to join {family}.", vi: "Chọn tên của bạn để vào {family}." },
  "join.notListed": { en: "I'm not on the list", vi: "Tôi chưa có trong danh sách" },

  // Join — empty list (frame 01b)
  "join.emptyTitle": { en: "Nobody here yet", vi: "Chưa có ai" },
  "join.emptyLine": {
    en: "You are the first. Add your name below.",
    vi: "Bạn là người đầu tiên. Thêm tên bạn bên dưới.",
  },
  "join.addMyName": { en: "Add my name", vi: "Thêm tên tôi" },

  // Join — add name (frame 02)
  "join.addYourself": { en: "Add yourself", vi: "Thêm bạn" },
  "join.yourName": { en: "Your name", vi: "Tên của bạn" },
  "join.color": { en: "Color", vi: "Màu" },
  "join.emoji": { en: "Emoji", vi: "Emoji" },
  "join.joinFamily": { en: "Join the family", vi: "Vào nhà" },
  "join.back": { en: "Back", vi: "Quay lại" },
  "join.pickMyName": { en: "Pick my name", vi: "Chọn tên của tôi" },

  // Start a new family from a one-time link
  "start.title": { en: "Start your family", vi: "Lập nhà mới" },
  "start.line": {
    en: "Name your family and add yourself. You will be the owner.",
    vi: "Đặt tên cho nhà và thêm bạn. Bạn sẽ là chủ nhà.",
  },
  "start.familyName": { en: "Family name", vi: "Tên nhà" },
  "start.button": { en: "Start family", vi: "Lập nhà" },
  "start.usedTitle": { en: "This link was already used", vi: "Link này đã được dùng" },
  "start.usedLine": {
    en: "Each new-family link works once. Ask for a new one.",
    vi: "Mỗi link lập nhà chỉ dùng được một lần. Hãy xin link mới.",
  },
  "start.invalidTitle": { en: "This link doesn't work", vi: "Link này không dùng được" },
  "start.invalidLine": {
    en: "Check the link, or ask for a new one.",
    vi: "Hãy kiểm tra lại link, hoặc xin link mới.",
  },
  "start.closedTitle": { en: "New families need an invite", vi: "Lập nhà mới cần link mời" },
  "start.closedLine": {
    en: "This DoneYet is invite-only. Ask the person who runs it for a new-family link.",
    vi: "DoneYet này chỉ lập nhà bằng link mời. Hãy xin link lập nhà từ người quản lý.",
  },
  "start.newFamily": { en: "Start a new family", vi: "Lập nhà mới" },
  "error.tooMany": {
    en: "Too many families started from here. Try again in an hour.",
    vi: "Đã lập quá nhiều nhà từ đây. Hãy thử lại sau một giờ.",
  },
  "error.busy": {
    en: "Lots of new families right now. Try again in a few minutes.",
    vi: "Hiện có rất nhiều nhà mới. Hãy thử lại sau vài phút.",
  },
  "error.familyNameEmpty": { en: "Type a family name.", vi: "Hãy nhập tên nhà." },
  "error.familyNameTooLong": { en: "Keep the family name to 40 characters.", vi: "Tên nhà dài tối đa 40 ký tự." },

  // A phone in one family opens another family's link
  "switch.title": { en: "Switch family?", vi: "Đổi nhà?" },
  "switch.joinLine": {
    en: "You're in {from}. Switch to {to}? This phone leaves {from}.",
    vi: "Bạn đang ở {from}. Chuyển sang {to}? Điện thoại này sẽ rời {from}.",
  },
  "switch.startLine": {
    en: "You're in {from}. Start a new family? This phone leaves {from}.",
    vi: "Bạn đang ở {from}. Lập nhà mới? Điện thoại này sẽ rời {from}.",
  },
  "switch.stay": { en: "Stay", vi: "Ở lại" },
  "switch.switch": { en: "Switch", vi: "Chuyển" },

  // Errors shared by join and settings
  "error.memberNotFound": {
    en: "That name is gone. Pick again.",
    vi: "Tên này không còn. Hãy chọn lại.",
  },
  "error.nameEmpty": { en: "Type your name.", vi: "Hãy nhập tên của bạn." },
  "error.nameTooLong": {
    en: "Keep your name to 24 characters.",
    vi: "Tên dài tối đa 24 ký tự.",
  },
  "error.nameTaken": {
    en: "That name is already on the list.",
    vi: "Tên này đã có trong danh sách.",
  },
  "error.generic": { en: "Something went wrong. Try again.", vi: "Có lỗi xảy ra. Hãy thử lại." },

  // Install guide
  "install.title": {
    en: "Put DoneYet on your home screen",
    vi: "Đưa DoneYet ra màn hình chính",
  },
  "install.iphoneLine": {
    en: "It opens like an app. On iPhone, it is also the only way to get alerts.",
    vi: "DoneYet mở như một ứng dụng. Trên iPhone, đây cũng là cách duy nhất để nhận thông báo.",
  },
  "install.androidLine": {
    en: "It opens full screen, like any other app on your phone.",
    vi: "DoneYet mở toàn màn hình, như mọi ứng dụng khác trên điện thoại.",
  },
  "install.step1": {
    en: "Tap ••• next to the address, then Share",
    vi: "Nhấn ••• cạnh thanh địa chỉ, rồi chọn Share",
  },
  "install.step1Note": {
    en: "Older iPhone: tap Share at the bottom.",
    vi: "iPhone đời cũ: nhấn Share ở dưới cùng.",
  },
  "install.step2": {
    en: "Scroll down and tap Add to Home Screen",
    vi: "Kéo xuống và chọn Add to Home Screen",
  },
  "install.step3": {
    en: "Tap Add, then open DoneYet from its icon",
    vi: "Nhấn Add, rồi mở DoneYet từ biểu tượng của nó",
  },
  "install.step3Note": {
    en: "Keep “Open as Web App” on.",
    vi: "Giữ “Open as Web App” ở chế độ bật.",
  },
  "install.notNow": { en: "Not now", vi: "Để sau" },
  "install.installApp": { en: "Install DoneYet", vi: "Cài DoneYet" },
  "install.androidFallback": {
    en: "No button? Tap ⋮ in Chrome, then “Add to home screen”.",
    vi: "Không thấy nút? Nhấn ⋮ trong Chrome, rồi chọn “Add to home screen”.",
  },

  // In-app browser (BR-66)
  "inAppBrowser.openSafariTitle": { en: "Open in Safari", vi: "Mở bằng Safari" },
  "inAppBrowser.openSafariLine": {
    en: "DoneYet installs only from Safari. Open this app's menu, then open the page in Safari.",
    vi: "DoneYet chỉ cài được từ Safari. Mở menu của ứng dụng này, rồi mở trang bằng Safari.",
  },
  "inAppBrowser.openChromeTitle": { en: "Open in Chrome", vi: "Mở bằng Chrome" },
  "inAppBrowser.openChromeLine": {
    en: "DoneYet installs best from Chrome. Open this app's menu, then open the page in Chrome.",
    vi: "DoneYet cài tốt nhất từ Chrome. Mở menu của ứng dụng này, rồi mở trang bằng Chrome.",
  },
  "inAppBrowser.copyLink": { en: "Copy link", vi: "Chép link" },
  "inAppBrowser.linkCopied": { en: "Link copied", vi: "Đã chép link" },

  // Today
  "today.title": { en: "Today", vi: "Hôm nay" },
  "today.atTime": { en: "at {time}", vi: "lúc {time}" },
  "today.saving": { en: "Saving…", vi: "Đang lưu…" },
  "today.notDone": { en: "Not done yet", vi: "Chưa làm" },
  "today.doneByName": { en: "Done by {name}", vi: "{name} đã làm" },
  "today.doneByYou": { en: "Done by you", vi: "Bạn đã làm" },
  "today.flipBackToUndo": { en: "Flip back to undo", vi: "Gạt lại để hoàn tác" },
  "today.dayLate": { en: "1 day late", vi: "Trễ 1 ngày" },
  "today.daysLate": { en: "{n} days late", vi: "Trễ {n} ngày" },
  "today.muteChore": { en: "Mute alerts for {chore}", vi: "Tắt thông báo cho {chore}" },
  "today.unmuteChore": { en: "Turn on alerts for {chore}", vi: "Bật thông báo cho {chore}" },
  "today.pausedUntil": { en: "Paused until {date}", vi: "Tạm dừng đến {date}" },
  "today.paused": { en: "Paused", vi: "Tạm dừng" },
  "today.allTitle": { en: "All chores", vi: "Tất cả việc" },
  "today.notDueToday": { en: "Not due today", vi: "Hôm nay không có" },
  "today.skipChore": { en: "Skip {chore} this time", vi: "Bỏ qua {chore} lần này" },
  "today.editChore": { en: "Edit {chore}", vi: "Sửa {chore}" },
  "today.cantEdit": {
    en: "Sorry, only the person who added this chore, or a manager, can edit it.",
    vi: "Xin lỗi, chỉ người thêm việc này, hoặc quản lý, mới sửa được.",
  },
  "today.undoSkip": { en: "Undo skip", vi: "Hủy bỏ qua" },
  "today.skippedByYou": { en: "Skipped by you", vi: "Bạn đã bỏ qua" },
  "today.skippedByName": { en: "Skipped by {name}", vi: "{name} đã bỏ qua" },
  "today.missedOnce": { en: "Missed last time", vi: "Lần trước bị bỏ lỡ" },
  "today.missedTimes": { en: "Missed {n} times in a row", vi: "Bỏ lỡ {n} lần liên tiếp" },
  "today.private": { en: "Only you see this", vi: "Chỉ bạn thấy việc này" },
  "today.emptyTitle": { en: "Nothing due today", vi: "Hôm nay không có việc" },
  "today.emptyLine": {
    en: "Enjoy the quiet. Chores show here on their days.",
    vi: "Nghỉ ngơi nhé. Việc sẽ hiện ở đây vào đúng ngày.",
  },

  // Toasts
  "toast.alreadyDoneTitle": { en: "Already done by {name}", vi: "{name} đã làm rồi" },
  "toast.alreadyDoneLine": { en: "No need to do it again.", vi: "Không cần làm lại nữa." },
  "toast.mutedTitle": { en: "Muted for you", vi: "Đã tắt thông báo cho bạn" },
  "toast.mutedLine": {
    en: "No alerts about {chore} on your phones.",
    vi: "Điện thoại của bạn sẽ không báo về {chore}.",
  },
  "toast.skippedTitle": { en: "Skipped", vi: "Đã bỏ qua" },
  "toast.skippedLine": { en: "{chore} skipped until next time.", vi: "Bỏ qua {chore} đến lần sau." },
  "toast.unskippedTitle": { en: "Skip undone", vi: "Đã hoàn tác bỏ qua" },
  "toast.unskippedLine": { en: "{chore} is back on Today.", vi: "{chore} đã trở lại Hôm nay." },
  "toast.alreadySkippedTitle": { en: "Already skipped by {name}", vi: "{name} đã bỏ qua rồi" },
  "toast.unmutedTitle": { en: "Alerts on for you", vi: "Đã bật thông báo cho bạn" },
  "toast.unmutedLine": {
    en: "You hear about {chore} again.",
    vi: "Bạn sẽ lại nhận thông báo về {chore}.",
  },
  "alert.done": {
    en: "{emoji} {name} did {chore} ({slot}) at {time}",
    vi: "{emoji} {name} đã làm {chore} ({slot}) lúc {time}",
  },
  "alert.undone": {
    en: "↩️ {name} undid {chore} ({slot})",
    vi: "↩️ {name} đã hoàn tác {chore} ({slot})",
  },
  "alert.reminder": {
    en: "⏰ Time for {emoji} {chore} ({slot})",
    vi: "⏰ Đến giờ {emoji} {chore} ({slot})",
  },
  "alert.late": {
    en: "⚠️ Still not done: {emoji} {chore} ({slot})",
    vi: "⚠️ Vẫn chưa làm: {emoji} {chore} ({slot})",
  },
  "alert.dayLate": {
    en: "⚠️ {emoji} {chore} ({slot}) is 1 day late",
    vi: "⚠️ {emoji} {chore} ({slot}) đã trễ 1 ngày",
  },
  "alert.daysLate": {
    en: "⚠️ {emoji} {chore} ({slot}) is {n} days late",
    vi: "⚠️ {emoji} {chore} ({slot}) đã trễ {n} ngày",
  },
  "alert.madeManager": { en: "⭐ You are now a manager.", vi: "⭐ Bạn đã được làm quản lý." },
  "alert.unmadeManager": { en: "You are no longer a manager.", vi: "Bạn không còn là quản lý." },
  "alert.inviteRequest": { en: "📨 {name} ({email}) asked for an invite.", vi: "📨 {name} ({email}) muốn có link mời." },
  "alert.signupsPaused": {
    en: "New families paused: {n} started in the last hour.",
    vi: "Tạm dừng lập nhà mới: {n} nhà đã lập trong một giờ qua.",
  },
  "alert.inviteSent": { en: "📨 Link sent to {name}.", vi: "📨 Đã gửi link cho {name}." },
  "toast.offlineTitle": { en: "Not saved — no connection", vi: "Chưa lưu — mất kết nối" },
  "toast.offlineLine": {
    en: "Check your internet, then try again.",
    vi: "Kiểm tra mạng, rồi thử lại.",
  },

  // Banners
  "banner.alertsOffTitle": { en: "Turn on alerts", vi: "Bật thông báo" },
  "banner.alertsOffLine": {
    en: "Know the moment someone does a chore.",
    vi: "Biết ngay khi có người làm xong việc.",
  },
  "banner.turnOn": { en: "Turn on", vi: "Bật" },
  "banner.installFirstTitle": { en: "Install DoneYet first", vi: "Cài DoneYet trước" },
  "banner.installFirstLine": {
    en: "To get alerts on iPhone.",
    vi: "Để nhận thông báo trên iPhone.",
  },
  "banner.howToInstall": { en: "How to install", vi: "Cách cài" },

  // Settings
  "settings.title": { en: "Settings", vi: "Cài đặt" },
  "settings.you": { en: "You", vi: "Bạn" },
  "settings.nameColorEmoji": { en: "Name, color, and emoji", vi: "Tên, màu và emoji" },
  "settings.edit": { en: "Edit", vi: "Sửa" },
  "settings.languageSection": { en: "Language · Ngôn ngữ", vi: "Language · Ngôn ngữ" },
  "settings.tiengViet": { en: "Tiếng Việt", vi: "Tiếng Việt" },
  "settings.english": { en: "English", vi: "English" },
  "settings.alerts": { en: "Alerts", vi: "Thông báo" },
  "settings.alertsOnTitle": {
    en: "On for this phone",
    vi: "Đang bật trên điện thoại này",
  },
  "settings.alertsOnLine": {
    en: "You hear when a chore is due, done, or late.",
    vi: "Bạn sẽ biết khi việc tới giờ, xong, hoặc bị trễ.",
  },
  "settings.alertsOffTitle": {
    en: "Off for this phone",
    vi: "Đang tắt trên điện thoại này",
  },
  "settings.alertsOffLine": {
    en: "Turn on to hear when a chore is due, done, or late.",
    vi: "Bật để biết khi việc tới giờ, xong, hoặc bị trễ.",
  },
  "settings.alertsChoresLine": {
    en: "Alert by chore",
    vi: "Thông báo theo việc",
  },
  "settings.choreAlerts": { en: "Chore alerts", vi: "Báo việc" },
  "settings.choreAlertsOn": { en: "{on} of {n} chores on", vi: "{on}/{n} việc đang bật" },
  "settings.alertsForChore": { en: "Alerts for {chore}", vi: "Thông báo cho {chore}" },
  "settings.alertsDeniedLine": {
    en: "Allow alerts for DoneYet in your phone's settings.",
    vi: "Cho phép DoneYet gửi thông báo trong phần cài đặt của điện thoại.",
  },
  "settings.alertsUnsupportedLine": {
    en: "This browser cannot show alerts.",
    vi: "Trình duyệt này không hiện được thông báo.",
  },
  "settings.editYouTitle": { en: "Edit you", vi: "Sửa thông tin" },
  "settings.save": { en: "Save", vi: "Lưu" },
  "settings.inviteSection": { en: "Invite", vi: "Mời" },
  "settings.shareLink": { en: "Share family link", vi: "Chia sẻ link gia đình" },
  "settings.shareLinkLine": {
    en: "Send it to someone new so they can join.",
    vi: "Gửi cho người mới để họ vào nhà.",
  },
  "settings.shareMessage": {
    en: "Join our family on DoneYet",
    vi: "Vào nhà mình trên DoneYet nhé",
  },
  "settings.manageSection": { en: "Manage", vi: "Quản lý" },
  "settings.familyRow": { en: "Family", vi: "Gia đình" },
  "settings.familyRowLine": { en: "{n} people · roles and link", vi: "{n} người · vai trò và link" },
  "settings.familyRowLineOne": { en: "1 person · roles and link", vi: "{n} người · vai trò và link" },
  "settings.choresRow": { en: "Chores", vi: "Việc nhà" },
  "settings.choresRowLine": {
    en: "{n} chores · add, edit, pause",
    vi: "{n} việc · thêm, sửa, tạm dừng",
  },
  "settings.choresRowLineOne": { en: "1 chore · add, edit, pause", vi: "{n} việc · thêm, sửa, tạm dừng" },
  "settings.developerRow": { en: "Developer", vi: "Nhà phát triển" },
  "settings.developerRowLine": { en: "{n} invite requests waiting", vi: "{n} người xin link đang chờ" },
  "settings.developerRowLineOne": { en: "1 invite request waiting", vi: "{n} người xin link đang chờ" },
  "settings.developerRowLineNone": { en: "No invite requests waiting", vi: "Chưa có ai xin link" },
  "developer.numbersSection": { en: "Invite numbers", vi: "Số link mời" },
  "developer.sentAuto": { en: "Sent automatically", vi: "Gửi tự động" },
  "developer.left": { en: "Left of {limit}", vi: "Còn lại / {limit}" },
  "developer.sentByHand": { en: "Sent by hand", vi: "Gửi tay" },
  "developer.waiting": { en: "Waiting", vi: "Đang chờ" },

  // Family management
  "family.count": { en: "{n} people", vi: "{n} người" },
  "family.countOne": { en: "1 person", vi: "{n} người" },
  "family.owner": { en: "Owner", vi: "Chủ nhà" },
  "family.manager": { en: "Manager", vi: "Quản lý" },
  "family.actionsFor": { en: "Options for {name}", vi: "Tuỳ chọn cho {name}" },
  "family.alertsOff": { en: "Alerts off", vi: "Thông báo đang tắt" },
  "family.alertsOffNote": {
    en: "🔕 None of their phones can get alerts.",
    vi: "🔕 Không điện thoại nào của họ nhận được thông báo.",
  },
  "family.makeManager": { en: "Make manager", vi: "Cho làm quản lý" },
  "family.makeManagerLine": {
    en: "They can run the family and the chores.",
    vi: "Họ sẽ quản lý được gia đình và việc nhà.",
  },
  "family.removeManager": { en: "Remove manager role", vi: "Bỏ vai trò quản lý" },
  "family.removeManagerLine": { en: "They stay in the family.", vi: "Họ vẫn ở trong nhà." },
  "family.remove": { en: "Remove from family", vi: "Xoá khỏi gia đình" },
  "family.removeLine": { en: "Their phone loses access.", vi: "Điện thoại của họ mất quyền vào." },
  "family.cancel": { en: "Cancel", vi: "Huỷ" },
  "family.confirmRemoveTitle": {
    en: "Remove {name} from the family?",
    vi: "Xoá {name} khỏi gia đình?",
  },
  "family.confirmRemoveLine": {
    en: "{name}'s phone loses access right away. Their past marks stay. They can rejoin with the family link.",
    vi: "Điện thoại của {name} mất quyền vào ngay. Các lần đã làm vẫn giữ nguyên. {name} có thể vào lại bằng link gia đình.",
  },
  "family.confirmRemoveButton": { en: "Remove {name}", vi: "Xoá {name}" },
  "family.linkSection": { en: "Family link", vi: "Link gia đình" },
  "family.resetTitle": { en: "Reset family link", vi: "Đổi link gia đình" },
  "family.resetLine": {
    en: "The old link stops working. Everyone already in stays in.",
    vi: "Link cũ sẽ ngừng hoạt động. Ai đã vào nhà vẫn ở lại.",
  },
  "family.resetButton": { en: "Reset", vi: "Đổi" },
  "family.confirmResetTitle": { en: "Reset the family link?", vi: "Đổi link gia đình?" },
  "family.confirmResetLine": {
    en: "Nobody can join with the old link. Everyone already in stays in. You get a new link to share.",
    vi: "Không ai vào được bằng link cũ nữa. Ai đã vào nhà vẫn ở lại. Bạn sẽ có link mới để chia sẻ.",
  },
  "family.confirmResetButton": { en: "Reset link", vi: "Đổi link" },
  "family.newLinkTitle": { en: "New link ready", vi: "Đã có link mới" },
  "family.newLinkLine": {
    en: "The old link no longer works. Send this one to anyone who still needs to join.",
    vi: "Link cũ không dùng được nữa. Gửi link này cho ai còn cần vào nhà.",
  },
  "family.shareNewLink": { en: "Share new link", vi: "Chia sẻ link mới" },
  "family.newFamilySection": { en: "New family", vi: "Nhà mới" },
  "family.inviteTitle": { en: "Invite a new family", vi: "Mời một nhà mới" },
  "family.inviteLine": {
    en: "Make a one-time link. Another family uses it to start their own DoneYet.",
    vi: "Tạo link dùng một lần. Một nhà khác dùng link này để lập DoneYet riêng.",
  },
  "family.inviteButton": { en: "Make link", vi: "Tạo link" },
  "family.requestsTitle": { en: "Asked for an invite", vi: "Người xin link mời" },
  "family.requestRemove": { en: "Remove", vi: "Xoá" },
  "family.requestsWaiting": { en: "{n} waiting", vi: "{n} người đang chờ" },
  "family.requestSend": { en: "Send link", vi: "Gửi link" },
  "family.requestSent": { en: "Link sent to {name}", vi: "Đã gửi link cho {name}" },
  "family.requestSendFailed": { en: "Couldn't send. Try again later.", vi: "Chưa gửi được. Thử lại sau nhé." },
  "family.inviteReadyTitle": { en: "New-family link ready", vi: "Đã có link lập nhà" },
  "family.inviteReadyLine": {
    en: "It works once. Send it to the family who will start.",
    vi: "Link chỉ dùng được một lần. Gửi cho nhà sẽ lập.",
  },
  "family.shareInvite": { en: "Share link", vi: "Chia sẻ link" },
  "family.inviteMessage": { en: "Start your family on DoneYet", vi: "Lập nhà của bạn trên DoneYet nhé" },
  "sample.waterPlants": { en: "Water the plants", vi: "Tưới cây" },

  // Chores and schedules
  "chores.add": { en: "Add chore", vi: "Thêm việc" },

  // Spoken names for the member colours
  "color.pink": { en: "Pink", vi: "Hồng" },
  "color.peach": { en: "Peach", vi: "Cam đào" },
  "color.yellow": { en: "Yellow", vi: "Vàng" },
  "color.green": { en: "Green", vi: "Xanh lá" },
  "color.blue": { en: "Blue", vi: "Xanh dương" },
  "color.lavender": { en: "Lavender", vi: "Tím nhạt" },
  "color.sand": { en: "Sand", vi: "Be" },
  "chores.count": { en: "{n} chores", vi: "{n} việc" },
  "chores.countOne": { en: "1 chore", vi: "{n} việc" },
  "chores.emptyTitle": { en: "No chores yet", vi: "Chưa có việc nào" },
  "chores.emptyLine": {
    en: "Add one, and it shows on Today on its days.",
    vi: "Thêm một việc, nó sẽ hiện ở Hôm nay vào đúng ngày.",
  },
  "sched.everyDay": { en: "Every day", vi: "Hằng ngày" },
  "sched.everyN": { en: "Every {n} {unit}", vi: "{n} {unit} một lần" },
  "sched.everyWeek": { en: "Every week", vi: "Hằng tuần" },
  "sched.everyMonth": { en: "Every month", vi: "Hằng tháng" },
  "sched.afterLastDone": { en: "{repeat} after last done", vi: "{n} {unit} sau lần làm trước" },
  "sched.unitDay": { en: "days", vi: "ngày" },
  "sched.unitWeek": { en: "weeks", vi: "tuần" },
  "sched.unitMonth": { en: "months", vi: "tháng" },
  "sched.unitDayOne": { en: "day", vi: "ngày" },
  "sched.unitWeekOne": { en: "week", vi: "tuần" },
  "sched.unitMonthOne": { en: "month", vi: "tháng" },
  "sched.monthlyOn": { en: "Monthly on the {nth}", vi: "Ngày {n} hằng tháng" },
  "sched.everyWeekdays": { en: "Every {days}", vi: "Mỗi {days}" },
  "sched.allDay": { en: "All\u00a0day", vi: "Cả\u00a0ngày" },
  "sched.weekdaysLong": {
    en: "Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday",
    vi: "thứ Hai, thứ Ba, thứ Tư, thứ Năm, thứ Sáu, thứ Bảy, Chủ nhật",
  },
  "sched.weekdaysShort": {
    en: "Mon, Tue, Wed, Thu, Fri, Sat, Sun",
    vi: "T2, T3, T4, T5, T6, T7, CN",
  },

  // Chore editor
  "editor.newTitle": { en: "New chore", vi: "Việc mới" },
  "editor.editTitle": { en: "Edit chore", vi: "Sửa việc" },
  "editor.name": { en: "Name", vi: "Tên việc" },
  "editor.nameHint": {
    en: "Shows exactly as typed, in both languages.",
    vi: "Hiện đúng như bạn gõ, ở cả hai ngôn ngữ.",
  },
  "editor.emojiOwn": { en: "Type your own emoji", vi: "Gõ emoji của bạn" },
  "editor.note": { en: "Note · optional", vi: "Ghi chú · không bắt buộc" },
  "editor.notePlaceholder": {
    en: "e.g. Half a cup, no treats",
    vi: "VD: Nửa cốc hạt, không cho bánh",
  },
  "editor.repeat": { en: "Repeat", vi: "Lặp lại" },
  "editor.weekdays": { en: "Some weekdays", vi: "Theo thứ" },
  "editor.everyN": { en: "Every few…", vi: "Định kỳ" },
  "editor.monthly": { en: "Monthly", vi: "Hằng tháng" },
  "editor.every": { en: "Every", vi: "Cứ" },
  "editor.unit": { en: "Repeat unit", vi: "Đơn vị lặp" },
  "editor.countsFromToday": { en: "Counts from today", vi: "Tính từ hôm nay" },
  "editor.onDay": { en: "On day", vi: "Vào ngày" },
  "editor.shortMonths": {
    en: "Short months use their last day",
    vi: "Tháng thiếu ngày thì làm vào ngày cuối tháng",
  },
  "editor.times": { en: "Times", vi: "Giờ" },
  "editor.addTime": { en: "Add a time", vi: "Thêm giờ" },
  "editor.removeTime": { en: "Remove {time}", vi: "Xoá {time}" },
  "editor.marksStay": {
    en: "Today's and past marks stay, even if you change the times.",
    vi: "Các lần đã làm hôm nay và trước đây vẫn giữ nguyên, kể cả khi đổi giờ.",
  },
  "editor.doneToday": { en: "done by {name}", vi: "{name} đã làm" },
  "error.choreNameEmpty": { en: "Type a name for the chore.", vi: "Hãy nhập tên việc." },
  "error.noWeekday": { en: "Pick at least one day.", vi: "Chọn ít nhất một ngày." },
  "error.noTime": { en: "Add at least one time.", vi: "Thêm ít nhất một giờ." },
  "error.noMonthDay": { en: "Pick at least one day.", vi: "Chọn ít nhất một ngày." },
  "editor.onlyMe": { en: "Only me", vi: "Chỉ mình tôi" },
  "editor.fromLastDone": { en: "Count from last done", vi: "Tính từ lần làm trước" },
  "editor.fromLastDoneLine": {
    en: "The next turn counts from the day it is done.",
    vi: "Lần tới tính từ ngày làm xong.",
  },
  "editor.onlyMeLine": {
    en: "Only you will see this chore and its alerts.",
    vi: "Chỉ bạn thấy việc này và nhận thông báo của nó.",
  },
  "editor.pauseSection": { en: "Pause", vi: "Tạm dừng" },
  "editor.activeTitle": { en: "On", vi: "Đang bật" },
  "editor.activeLine": { en: "Shows on Today on its days.", vi: "Hiện ở Hôm nay vào đúng ngày." },
  "editor.pause": { en: "Pause", vi: "Tạm dừng" },
  "editor.pauseTitle": { en: "Pause {chore}?", vi: "Tạm dừng {chore}?" },
  "editor.pauseLine": {
    en: "It sits greyed at the bottom of Today. Nobody can mark it.",
    vi: "Việc này nằm mờ ở cuối Hôm nay. Không ai đánh dấu được.",
  },
  "editor.untilDate": { en: "Until a date", vi: "Đến một ngày" },
  "editor.untilDateLine": { en: "Back on Today on that day.", vi: "Hiện lại ở Hôm nay từ ngày đó." },
  "editor.untilResume": { en: "Until I resume it", vi: "Đến khi bật lại" },
  "editor.untilResumeLine": {
    en: "You or a manager can turn it back on.",
    vi: "Bạn hoặc người quản lý bật lại khi cần.",
  },
  "editor.pauseButton": { en: "Pause chore", vi: "Tạm dừng việc" },
  "editor.backOn": {
    en: "Back on Today on {date}.",
    vi: "Hiện lại ở Hôm nay từ {date}.",
  },
  "editor.backOnResume": {
    en: "Off Today until you resume it.",
    vi: "Không hiện ở Hôm nay đến khi bật lại.",
  },
  "editor.resume": { en: "Resume", vi: "Bật lại" },
  "editor.delete": { en: "Delete chore", vi: "Xoá việc" },
  "editor.confirmDeleteTitle": { en: "Delete {chore}?", vi: "Xoá {chore}?" },
  "editor.confirmDeleteLine": {
    en: "It leaves Today for everyone. Past records stay.",
    vi: "Việc này biến khỏi Hôm nay với mọi người. Lịch sử cũ vẫn giữ nguyên.",
  },
  "editor.confirmDeleteButton": { en: "Delete", vi: "Xoá" },
  "error.choreNameTooLong": {
    en: "Keep the name to 40 characters.",
    vi: "Tên tối đa 40 ký tự.",
  },
  "error.noteTooLong": {
    en: "Keep the note to 120 characters.",
    vi: "Ghi chú tối đa 120 ký tự.",
  },
  "error.timeDuplicate": { en: "That time is already there.", vi: "Giờ này đã có rồi." },

  // No access (frame 12) and can't-reach state
  "noAccess.title": { en: "DoneYet is for family only", vi: "DoneYet chỉ dành cho gia đình" },
  "noAccess.line": {
    en: "Ask your family for the DoneYet link. Open it on this phone to join.",
    vi: "Hãy xin gia đình link DoneYet. Mở link trên điện thoại này để tham gia.",
  },
  "ask.title": { en: "No family on DoneYet yet?", vi: "Chưa có nhà trên DoneYet?" },
  "ask.line": { en: "Ask for an invite to start your own.", vi: "Xin link mời để lập nhà của bạn." },
  "ask.name": { en: "Your name", vi: "Tên của bạn" },
  "ask.email": { en: "Email", vi: "Email" },
  "ask.send": { en: "Send request", vi: "Gửi yêu cầu" },
  "ask.privacy": {
    en: "We use your email only to send you a family link.",
    vi: "Email chỉ dùng để gửi bạn link lập nhà.",
  },
  "ask.what": { en: "What is DoneYet?", vi: "DoneYet là gì?" },
  "ask.errorFields": {
    en: "Check your name and email, then try again.",
    vi: "Kiểm tra lại tên và email, rồi thử lại.",
  },
  "ask.errorRetry": { en: "That didn't send. Try again in a moment.", vi: "Chưa gửi được. Thử lại sau chút nhé." },
  "ask.thanks": { en: "Thanks, {name}", vi: "Cảm ơn {name}" },
  "ask.thanksLine": {
    en: "We'll email you a family link. Open it on your phone to name your family and add yourself.",
    vi: "Chúng tôi sẽ email cho bạn link lập nhà. Mở link trên điện thoại để đặt tên nhà và thêm bạn vào.",
  },
  "ask.checkSpam": { en: "Not there in a few minutes? Check your Spam or Updates folder.", vi: "Chưa thấy email sau vài phút? Xem mục Thư rác (Spam) hoặc Cập nhật (Updates)." },
  "ask.sendingTo": { en: "Sending to", vi: "Gửi tới" },
  "ask.wrongEmail": { en: "Wrong email?", vi: "Sai email?" },
  "ask.fix": { en: "Fix it", vi: "Sửa lại" },
  "offline.title": { en: "Can't reach DoneYet", vi: "Không kết nối được DoneYet" },
  "offline.line": {
    en: "Check your internet. DoneYet will update when it's back.",
    vi: "Kiểm tra mạng. DoneYet sẽ tự cập nhật khi có mạng lại.",
  },

  // History
  "history.title": { en: "History", vi: "Lịch sử" },
  "history.yesterday": { en: "Yesterday", vi: "Hôm qua" },
  "history.all": { en: "All", vi: "Tất cả" },
  "history.filterLabel": { en: "Filter by chore", vi: "Lọc theo việc" },
  "history.notDone": { en: "Nobody did it", vi: "Không ai làm" },
  "history.nothingDue": { en: "Nothing was due", vi: "Không có việc nào" },
  "history.loadingMore": { en: "Loading older days…", vi: "Đang tải các ngày trước…" },
  "history.started": {
    en: "DoneYet started on {date}",
    vi: "Nhà mình bắt đầu dùng DoneYet từ {date}",
  },
  "history.emptyTitle": { en: "No history yet", vi: "Chưa có lịch sử" },
  "history.emptyLine": {
    en: "Past days show here from tomorrow.",
    vi: "Từ ngày mai, các ngày đã qua sẽ hiện ở đây.",
  },
  "history.offlineLine": {
    en: "Check your internet, then try again.",
    vi: "Kiểm tra mạng, rồi thử lại.",
  },
  "history.retry": { en: "Try again", vi: "Thử lại" },
} as const satisfies Record<string, Entry>;

export type StringKey = keyof typeof STRINGS;

export function t(lang: Lang, key: StringKey, vars?: Record<string, string>): string {
  let text: string = STRINGS[key][lang];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, value);
    }
  }
  return text;
}

const COLOR_KEYS: Record<string, StringKey> = {
  "#F4C6D3": "color.pink",
  "#FBD9A8": "color.peach",
  "#F7E7A1": "color.yellow",
  "#C9E0C4": "color.green",
  "#BFD7F2": "color.blue",
  "#D9CCF0": "color.lavender",
  "#E3DAD0": "color.sand",
};

export function colorName(lang: Lang, color: string): string {
  const key = COLOR_KEYS[color];
  return key ? t(lang, key) : color;
}

const EN_WEEKDAYS = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];
const VI_WEEKDAYS = [
  "Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy",
];
const EN_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "Sunday, 27 September" / "Chủ nhật, 27 tháng 9". Reads the date string's
 * own calendar fields, not the local clock, so it is stable in any timezone. */
export function dateLine(lang: Lang, date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return lang === "vi"
    ? `${VI_WEEKDAYS[weekday]}, ${day} tháng ${month}`
    : `${EN_WEEKDAYS[weekday]}, ${day} ${EN_MONTHS[month - 1]}`;
}

/** Compact local time label from a stored HH:mm slot time; null is an all-day chore. */
export function slotLabel(lang: Lang, time: string | null): string {
  return time === null ? t(lang, "sched.allDay") : time.replace(/^0(?=\d:)/, "");
}

const EN_SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** A compact date using the calendar fields in YYYY-MM-DD. */
export function shortDate(lang: Lang, date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return lang === "vi" ? `${day}/${month}` : `${day} ${EN_SHORT_MONTHS[month - 1]}`;
}

/** English ordinal number, including the 11th–13th exceptions. */
export function ordinal(n: number): string {
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  const suffix = n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

export const UNIT_KEYS: Record<RepeatUnit, StringKey> = { day: "sched.unitDay", week: "sched.unitWeek", month: "sched.unitMonth" };
export const UNIT_ONE_KEYS: Record<RepeatUnit, StringKey> = { day: "sched.unitDayOne", week: "sched.unitWeekOne", month: "sched.unitMonthOne" };
const EVERY_ONE_KEYS: Record<RepeatUnit, StringKey> = { day: "sched.everyDay", week: "sched.everyWeek", month: "sched.everyMonth" };

/** How often a chore repeats, e.g. "Every Tuesday"; null when it is every day. */
export function repeatLine(lang: Lang, schedule: Schedule): string | null {
  if (isEveryDay(schedule)) return null;
  switch (schedule.kind) {
    case "daily":
      return null;
    case "weekdays": {
      const names = t(lang, schedule.weekdays.length === 1 ? "sched.weekdaysLong" : "sched.weekdaysShort").split(", ");
      return t(lang, "sched.everyWeekdays", { days: schedule.weekdays.map((weekday) => names[weekday - 1]).join(", ") });
    }
    case "everyN": {
      const n = String(schedule.n);
      const unit = t(lang, UNIT_KEYS[schedule.unit]);
      const repeat = schedule.n === 1 ? t(lang, EVERY_ONE_KEYS[schedule.unit]) : t(lang, "sched.everyN", { n, unit });
      return schedule.fromLastDone ? t(lang, "sched.afterLastDone", { repeat, n, unit }) : repeat;
    }
    case "monthly":
      return t(lang, "sched.monthlyOn", { nth: schedule.monthDays.map(ordinal).join(", ").replace(/, (?=[^,]*$)/, " and "), n: schedule.monthDays.join(", ") });
  }
}

/** One translated repeat description followed by its slot times. */
export function scheduleSummary(lang: Lang, schedule: Schedule, times: (string | null)[]): string {
  const head = repeatLine(lang, schedule) ?? t(lang, "sched.everyDay");
  return `${head} · ${times.map((time) => slotLabel(lang, time)).join(", ")}`;
}

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** UTC ms -> Vietnam-time "H:mm", e.g. "7:12", "19:05", "0:00". */
export function hm(ms: number): string {
  const minutesOfDay = Math.floor((ms + VN_OFFSET_MS) / 60_000) % (24 * 60);
  const positive = ((minutesOfDay % (24 * 60)) + 24 * 60) % (24 * 60);
  const hours = Math.floor(positive / 60);
  const minutes = positive % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}
