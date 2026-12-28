package wuwei

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"wuwei.local/app/internal/personal"
)

const draftPageSize = 6

// All write verbs are full, affirmative requests. Quotations, questions,
// negation, a plain "yes", and text embedded in a longer prompt never match.
var (
	listRequest      = regexp.MustCompile(`^(?:请|帮我)?(?:列出|查看|显示|看看|看下|有哪些|还有哪些|处理|审核)?(?:当前|我的|所有)?(?:待处理的?|待审核的?|待确认的?)?(?:记忆)?草稿(?:列表|有哪些|还有哪些|有多少|有吗|呢)?$`)
	workspaceRequest = regexp.MustCompile(`^(?:请|帮我)?(?:查看|显示|列出|看看|看下|回显|查询)?(?:herdr的?)?(?:当前|现在|关联的?|我的|所有)?(?:工作区|会话)(?:的)?(?:状态|进度|列表|有哪些|在做什么|情况|怎么样了?)?$|^herdr(?:当前|现在)?(?:在做什么|在干什么|在忙什么|有哪些工作区|状态|进度)$`)
	saveRequest      = regexp.MustCompile(`^(?:请|帮我)?(?:把|将)?(?:第?([1-6一二三四五六])|这)(?:条|个|份)?(?:草稿)?(?:保存为|记为|存为|存成|作为|采纳为|确认成|转为|设为|写入)(?:一条)?(事实|决定|决策)$`)
	discardRequest   = regexp.MustCompile(`^(?:请|帮我)?(?:忽略|驳回|丢弃|不采纳)(?:第?([1-6一二三四五六])|这)(?:条|个|份)?(?:草稿)?$`)
	discardSuffix    = regexp.MustCompile(`^(?:请|帮我)?(?:把|将)?(?:第?([1-6一二三四五六])|这)(?:条|个|份)(?:草稿)?(?:忽略|驳回|丢弃|不采纳)$`)
)

func conversationCommand(message string) (chatAction, bool) {
	name, arg := splitArgument(message)
	switch strings.ToLower(name) {
	case "/skills":
		if arg == "" {
			return chatAction{Kind: "skills"}, true
		}
	case "/drafts", "/memory":
		return chatAction{Kind: "drafts", Content: arg}, true
	case "/status", "/workspaces":
		return chatAction{Kind: "workspaces"}, true
	case "/approve", "/fact", "/decision", "/dismiss":
		action := strings.ToLower(name[1:])
		if action == "approve" {
			action = "fact"
		}
		return chatAction{Kind: action, Content: arg}, true
	}
	q := strings.ToLower(strings.Join(strings.Fields(message), ""))
	read := strings.TrimRight(q, "？?。！!")
	switch read {
	case "机器状态", "这台机器的状态", "查看机器状态", "当前机器状态", "这台机器在做什么", "这台机器怎么样", "本机状态":
		return chatAction{Kind: "workspaces"}, true
	case "技能", "技能列表", "查看技能", "查看已安装技能", "列出技能", "有哪些技能", "有哪些可用技能", "我有哪些技能", "你有哪些技能", "可以用哪些技能", "有哪些skill", "有哪些skills", "showskills", "listskills":
		return chatAction{Kind: "skills"}, true
	}
	if listRequest.MatchString(read) || read == "pendingdrafts" || read == "showpendingdrafts" {
		return chatAction{Kind: "drafts"}, true
	}
	if workspaceRequest.MatchString(read) || read == "herdrworkspaces" || read == "showherdrworkspaces" {
		return chatAction{Kind: "workspaces"}, true
	}
	q = strings.TrimRight(q, "。！!")
	if m := saveRequest.FindStringSubmatch(q); m != nil {
		action := "decision"
		if m[2] == "事实" {
			action = "fact"
		}
		return chatAction{Kind: action, Content: m[1]}, true
	}
	for _, pattern := range []*regexp.Regexp{discardRequest, discardSuffix} {
		if m := pattern.FindStringSubmatch(q); m != nil {
			return chatAction{Kind: "dismiss", Content: m[1]}, true
		}
	}
	return chatAction{}, false
}

func (t *personalTurn) draftCommand(a chatAction) chatReply {
	if a.Kind != "drafts" {
		index := 0
		if a.Content != "" {
			n, err := strconv.Atoi(a.Content)
			if err != nil || n < 1 || n > draftPageSize {
				n = 1 + slices.Index([]string{"一", "二", "三", "四", "五", "六"}, a.Content)
				if n == 0 {
					return chatReply{Reply: "请指定列表中的草稿编号，例如「第 1 条存为决定」。"}
				}
			}
			index = n
		}
		return chatReply{review: &personal.ChatReview{For: t.reviewFor, Index: index, Action: a.Kind}}
	}
	r := chatReply{draftList: true}
	if t.cfg.MemoryRoot == "" {
		r.Reply = "尚未绑定记忆库。可在设置中绑定后查看草稿。"
		return r
	}
	items, err := personal.ListInbox(t.cfg.MemoryRoot, t.cfg.IgnoredPaths)
	if err != nil {
		r.Reply = "无法读取草稿，请检查记忆库是否可用。"
		return r
	}
	if len(items) == 0 {
		r.Reply = "没有待处理的草稿。"
		return r
	}
	page := 1
	if a.Content != "" {
		page, err = strconv.Atoi(a.Content)
		if err != nil || page < 1 || page > 1+(len(items)-1)/draftPageSize {
			r.Reply = "找不到这一页。发送 /drafts 查看最新草稿。"
			return r
		}
	}
	start := (page - 1) * draftPageSize
	end := min(start+draftPageSize, len(items))
	for _, item := range items[start:end] {
		p, err := personal.PreviewDraft(t.cfg, item.Path)
		if err == nil {
			r.drafts = append(r.drafts, personal.ChatDraftRef{Path: item.Path, Version: p.Version})
		}
	}
	r.Reply = fmt.Sprintf("有 %d 条待处理草稿。", len(items))
	if len(items) > draftPageSize {
		r.Reply += fmt.Sprintf("当前是第 %d 页，按本页编号处理。", page)
	}
	if end < len(items) {
		r.Reply += fmt.Sprintf("发送 /drafts %d 查看下一页。", page+1)
	}
	if len(r.drafts) < end-start {
		r.Reply += "部分草稿无法读取，请检查文件格式。"
	}
	return r
}

// Resolve an ordinal against the exact list seen by the sender, never a
// freshly sorted inbox. A newer list, topic or changed file invalidates it.
func (t *personalTurn) commitReview(h *libraryHost, review personal.ChatReview) (string, *personal.ChatReview) {
	const stale = "草稿列表已变化。发送「查看待处理草稿」后再指定要处理的编号。"
	if review.For == "" {
		return "请先发送「查看待处理草稿」，再按编号处理。", nil
	}
	messages, err := personal.LoadChat(t.chatDir(), 0)
	if err != nil {
		return stale, nil
	}
	var refs []personal.ChatDraftRef
	for _, m := range slices.Backward(messages) {
		if m.Status == "topic" {
			break
		}
		// After an unrelated answer, an ordinal could refer to its own list.
		if m.Role == "assistant" && m.Review == nil && !m.ReviewHint {
			if m.ID == review.For {
				refs = m.Drafts
			}
			break
		}
	}
	if len(refs) == 0 {
		return stale, nil
	}
	if review.Index == 0 && len(refs) == 1 {
		review.Index = 1
	}
	if review.Index < 1 || review.Index > len(refs) {
		return "请指定列表里的编号，例如「第 1 条存为决定」。", nil
	}
	cfg, err := personal.LoadConfig(h.workspaceStateDir())
	if err != nil {
		return "无法读取记忆库设置，草稿未处理。", nil
	}
	ref := refs[review.Index-1]
	_, err = personal.ReviewDraft(cfg, personal.DraftReview{Path: ref.Path, Version: ref.Version, Action: review.Action})
	if err != nil {
		return "未能处理这条草稿。" + err.Error() + "。发送「查看待处理草稿」刷新列表。", nil
	}
	result := map[string]string{"fact": "已存为事实", "decision": "已存为决定", "dismiss": "已忽略"}[review.Action]
	return fmt.Sprintf("第 %d 条%s。", review.Index, result), &review
}
