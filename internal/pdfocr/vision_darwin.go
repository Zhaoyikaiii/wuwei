package pdfocr

import (
	"context"
	"errors"
	"runtime"
	"sync"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// MyGo packages desktop builds without cgo. Load Vision once in-process,
// keeping images in memory and using an autorelease pool for each request.
var loadVision = sync.OnceValue(func() error {
	_, err := purego.Dlopen("/System/Library/Frameworks/Vision.framework/Vision", purego.RTLD_NOW|purego.RTLD_LOCAL)
	return err
})

func recognize(ctx context.Context, raw []byte) ([]Line, error) {
	if len(raw) == 0 {
		return nil, errors.New("无效的图像")
	}
	if err := loadVision(); err != nil {
		return nil, err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	sel := objc.RegisterName
	class := func(name string) objc.ID { return objc.ID(objc.GetClass(name)) }
	pool := class("NSAutoreleasePool").Send(sel("new"))
	defer pool.Send(sel("drain"))
	data := class("NSData").Send(sel("dataWithBytes:length:"), &raw[0], len(raw))
	handler := class("VNImageRequestHandler").Send(sel("alloc")).Send(sel("initWithData:options:"), data, class("NSDictionary").Send(sel("dictionary")))
	request := class("VNRecognizeTextRequest").Send(sel("new"))
	release := sel("release")
	defer handler.Send(release)
	defer request.Send(release)
	if handler == 0 || request == 0 {
		return nil, errors.New("系统文字识别不可用")
	}
	langs := class("NSMutableArray").Send(sel("array"))
	for _, language := range []string{"zh-Hans", "en-US"} {
		langs.Send(sel("addObject:"), class("NSString").Send(sel("stringWithUTF8String:"), language))
	}
	request.Send(sel("setRecognitionLanguages:"), langs)
	requests := class("NSArray").Send(sel("arrayWithObject:"), request)
	if !objc.Send[bool](handler, sel("performRequests:error:"), requests, uintptr(0)) {
		return nil, errors.New("系统文字识别失败")
	}
	results := request.Send(sel("results"))
	count := objc.Send[uint](results, sel("count"))
	index, top, first := sel("objectAtIndex:"), sel("topCandidates:"), sel("firstObject")
	box, text, utf8 := sel("boundingBox"), sel("string"), sel("UTF8String")
	type rect struct{ X, Y, W, H float64 }
	var lines []Line
	for i := range count {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		item := results.Send(index, i)
		best := item.Send(top, 1).Send(first)
		if best == 0 {
			continue
		}
		b := objc.Send[rect](item, box)
		lines = append(lines, Line{
			Text: objc.Send[string](best.Send(text), utf8),
			X0:   max(0, b.X), Y0: max(0, 1-b.Y-b.H),
			X1: min(1, b.X+b.W), Y1: min(1, 1-b.Y),
		})
	}
	return lines, nil
}
